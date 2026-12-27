import { BrowserWindow, Menu, app, dialog, ipcMain, shell } from 'electron'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AppState, PanelRequest, Strip } from '../shared/types'
import { isLanguage, translate } from '../shared/i18n'
import { Controller } from './controller'
import type { Engine } from './engine/Engine'
import { MockEngine } from './engine/MockEngine'
import { NativeEngine } from './engine/NativeEngine'
import { Store } from './store'
import { defaultDirs, demoPlugins, envDirs, registeredVst2Dirs, scanPlugins } from './plugins'
import type { VstPlugin } from '../shared/plugins'

// ---- command line (also used by the automated screenshot test) -----------------------------------------
const arg = (name: string): string | undefined => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const flag = (name: string): boolean => process.argv.includes(`--${name}`)

// A native plug-in panel is a separate window on top of the Studio window. Chromium's native window
// occlusion tracker then treats the Studio window as covered and throttles its rendering, which makes
// the whole app feel slow while a panel is open. The app has to stay live (meters, timers), so turn
// that throttling off. Must be set before app is ready.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')
app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.commandLine.appendSwitch('disable-background-timer-throttling')

const dataDir = arg('data-dir') ?? join(app.getPath('userData'), 'data')
const shotFile = arg('screenshot')
const evalCode = arg('eval') // test hook: JavaScript run in the page before the screenshot

function createEngine(): Engine {
  const exe = app.isPackaged ? join(process.resourcesPath, 'engine', 'eapo-engine.exe') : join(__dirname, '../../engine-bin/eapo-engine.exe')
  if (process.platform === 'win32' && !flag('mock') && !process.env.EAPO_MOCK && existsSync(exe)) return new NativeEngine(exe)
  return new MockEngine()
}

let win: BrowserWindow | null = null
let controller: Controller

function send(channel: string, ...args: unknown[]): void {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args)
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1280,
    height: 780,
    minWidth: 980,
    minHeight: 560,
    backgroundColor: '#23282c',
    title: 'Equalizer APO Studio',
    autoHideMenuBar: true,
    frame: false, // the app draws its own title bar (like the FL Studio mixer)
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false // keep rendering while a native plug-in window has the focus
    }
  })
  if (process.env['ELECTRON_RENDERER_URL']) win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  else win.loadFile(join(__dirname, '../renderer/index.html'))

  win.webContents.on('console-message', (...a: any[]) => {
    const m = a[0]?.message ?? a[2]
    if (m && (a[0]?.level === 'error' || a[0]?.level === 3 || a[1] === 3)) console.error('[renderer]', m)
  })

  if (shotFile) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        if (evalCode) {
          try {
            await win!.webContents.executeJavaScript(evalCode)
          } catch (e) {
            console.error('eval failed:', e)
          }
          await new Promise((r) => setTimeout(r, 700))
        }
        const img = await win!.webContents.capturePage()
        writeFileSync(shotFile, img.toPNG())
        app.quit()
      }, 1500)
    })
  }
}

// only one copy of the app: a second start brings the running window to the front and exits
if (!app.requestSingleInstanceLock()) app.exit(0)
app.on('second-instance', () => {
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
})

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null)
  const store = new Store(dataDir)
  controller = new Controller(createEngine(), store)
  controller.setLanguage(store.loadLanguage())

  // --demo: fill an empty data directory with sample strips
  if (flag('demo') && store.load().strips.length === 0) store.save(demoState())

  ipcMain.handle('state:load', async () => {
    const s = store.load()
    controller.setStrips(s.strips)
    return s
  })
  ipcMain.handle('state:save', (_e, state: AppState) => {
    controller.setStrips(state.strips)
    controller.setAutoApplyOnStart(state.autoApplyOnStart !== false)
    store.save(state)
  })
  ipcMain.handle('autostart:get', () => app.getLoginItemSettings().openAtLogin)
  ipcMain.handle('autostart:set', (_e, on: boolean) => {
    app.setLoginItemSettings({ openAtLogin: on === true })
    return app.getLoginItemSettings().openAtLogin
  })
  ipcMain.handle('language:set', (_e, language: unknown) => {
    if (!isLanguage(language)) return
    controller.setLanguage(language)
    store.saveLanguage(language)
  })
  ipcMain.handle('data:open', async () => {
    await shell.openPath(dataDir)
  })
  ipcMain.handle('devices', () => controller.devices())
  ipcMain.handle('asioDrivers', () => controller.asioDrivers())
  ipcMain.handle('listenVolume', (_e, id: string, db: number) => controller.setListenVolume(id, db))
  ipcMain.handle('status', () => controller.status())
  ipcMain.handle('assign', (_e, strip: Strip) => controller.assign(strip))
  ipcMain.handle('listen', (_e, strip: Strip) => controller.listen(strip))
  ipcMain.handle('release', (_e, id: string) => controller.release(id))
  ipcMain.handle('presets', () => store.presets())
  ipcMain.handle('preset:save', (_e, name: string, strip: Strip) => store.savePreset(name, strip))
  ipcMain.handle('preset:delete', (_e, name: string) => store.deletePreset(name))
  ipcMain.handle('preset:load', (_e, name: string) => store.loadPreset(name))
  ipcMain.handle('panel:open', async (_e, req: PanelRequest) => {
    // the plug-in window (a window of the engine process) is owned by this window: it stays in front of it
    const owner = win && process.platform === 'win32' ? win.getNativeWindowHandle().readBigUInt64LE(0).toString() : ''
    try {
      await controller.openPanel({ ...req, owner })
    } catch (e) {
      throw new Error((e as Error).message.replace(/^Error invoking remote method.*?: Error: /, ''))
    }
  })
  ipcMain.handle('panel:close', (_e, stripId: string, slotKey: string) => controller.closePanel(stripId, slotKey))
  ipcMain.handle('window:control', (_e, action: 'minimize' | 'maximize' | 'close') => {
    if (!win) return
    if (action === 'minimize') win.minimize()
    else if (action === 'maximize') win.isMaximized() ? win.unmaximize() : win.maximize()
    else win.close()
  })
  let pluginCache: VstPlugin[] | null = null
  ipcMain.handle('plugins', async (_e, rescan: boolean) => {
    if (pluginCache && !rescan) return pluginCache
    const dirs = envDirs() ?? defaultDirs(await registeredVst2Dirs())
    // no Windows (UI development) and no folders given: a sample list instead of an empty one
    pluginCache = process.platform !== 'win32' && !envDirs() ? demoPlugins() : scanPlugins(dirs)
    return pluginCache
  })
  ipcMain.handle('pickFile', async (_e, kind: 'ir' | 'vst') => {
    const name = translate(controller.getLanguage(), kind === 'ir' ? 'dialog.impulseResponse' : 'dialog.vstPlugin')
    const filters =
      kind === 'ir'
        ? [{ name, extensions: ['wav', 'flac', 'ogg', 'aif', 'aiff'] }]
        : [{ name, extensions: ['vst3', 'dll'] }]
    const r = await dialog.showOpenDialog(win!, { properties: ['openFile'], filters })
    return r.canceled ? null : r.filePaths[0]
  })

  controller.on('levels', (l) => send('levels', l))
  controller.on('status', (s) => send('status', s))
  controller.on('message', (m) => send('message', m))
  controller.on('devices', () => void controller.devices().then((d) => send('devices', d)))
  controller.on('panel', (id: string, slotKey: string, extra: string) => send('panel:state', id, slotKey, extra))
  controller.on('panelClosed', (id: string, slotKey: string) => send('panel:closed', id, slotKey))

  createWindow()

  // start the streams of the saved strips, then watch the driver / device state. Wait for the window so the
  // "applying..." messages of the startup pass are visible (a first install may ask for administrator rights).
  const state = store.load()
  controller.setStrips(state.strips)
  controller.setAutoApplyOnStart(state.autoApplyOnStart !== false)
  const start = (): void => void controller.restoreAll().then(() => controller.pollStatus())
  let started = false
  const startOnce = (): void => {
    if (started) return
    started = true
    start()
  }
  if (win) {
    win.webContents.once('did-finish-load', startOnce)
    // never hold the streams back if the page reports the load before this line (or fails to)
    win.webContents.once('did-fail-load', startOnce)
    setTimeout(startOnce, 4000).unref()
  } else startOnce()
  setInterval(() => void controller.pollStatus(), 2500).unref()
})

app.on('window-all-closed', () => {
  controller?.dispose()
  app.quit()
})

// ---- demo content (--demo) ---------------------------------------------------------------------------
import { EFFECTS, GRAPHIC_FREQS, newBand, newStrip, newUid } from '../shared/effects'

function demoState(): AppState {
  const mk = (i: number, id: string, kind: Strip['kind'], dev: string, name: string): Strip => {
    const s = newStrip(i, id)
    s.kind = kind
    s.physicalId = dev
    s.physicalName = name
    s.name = name
    return s
  }
  const a = mk(0, 'demo-a', 'output', 'out-speakers', 'Speakers (Realtek Audio)')
  a.volumeDb = -3
  a.slots[0] = {
    type: 'peq',
    enabled: true,
    uid: newUid(),
    bands: [
      newBand({ type: 'LS', freq: 90, gain: 4, q: 0.7 }),
      newBand({ freq: 400, gain: -2.5, q: 1.4 }),
      newBand({ freq: 3200, gain: 2, q: 2 }),
      newBand({ type: 'HS', freq: 9000, gain: -3, q: 0.7 }),
      newBand({ type: 'HP', freq: 30, q: 0.7 })
    ]
  }
  a.slots[1] = { type: 'vst', enabled: true, uid: newUid(), library: 'C:\\Program Files\\Common Files\\VST3\\Compressor.vst3', extra: '' }
  a.slots[2] = { type: 'delay', enabled: false, uid: newUid(), value: 10, unit: 'ms' }
  const b = mk(1, 'demo-b', 'output', 'out-headphones', 'Headphones (USB DAC)')
  b.slots[0] = { ...EFFECTS[2].create(), gains: GRAPHIC_FREQS.map((f) => (f < 100 ? 4 : f > 8000 ? 3 : -1)) } as any
  const c = mk(2, 'demo-c', 'input', 'in-mic', 'Microphone (Realtek Audio)')
  c.volumeDb = 4.5
  c.slots[0] = { type: 'preamp', enabled: true, uid: newUid(), gain: -3 }
  const d = newStrip(3, 'demo-d')
  return { strips: [a, b, c, d], selected: 'demo-a', autoApplyOnStart: true }
}
