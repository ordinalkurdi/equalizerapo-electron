import { ChildProcessWithoutNullStreams, spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { createInterface } from 'node:readline'
import type { PhysicalDevice } from '../../shared/types'
import type { ApoStatus, Engine, ListenOptions, PanelOptions } from './Engine'

const APO_TIMEOUT_MS = 200000

/**
 * Windows cannot execute a .js/.cjs/.mjs file directly (spawn fails with EFTYPE), so script engines
 * are handed to the Node/Electron binary instead. Real engines (eapo-engine.exe) are spawned as-is.
 */
export function engineSpawn(exePath: string, args: string[] = []): { command: string; args: string[]; env?: NodeJS.ProcessEnv } {
  if (!/\.[cm]?js$/i.test(exePath)) return { command: exePath, args }
  // ELECTRON_RUN_AS_NODE makes process.execPath behave like node when the app runs in Electron.
  return { command: process.execPath, args: [exePath, ...args], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }
}

interface Pending {
  resolve: (v: any) => void
  reject: (e: Error) => void
  timer: NodeJS.Timeout
}

/**
 * Talks to eapo-engine.exe (engine/EngineHost.cpp): one request per line "id<TAB>command<TAB>args...",
 * one JSON object per line back. The engine runs the WASAPI streams and the filter chain in its own process,
 * so a crashing VST plug-in can never take the UI down.
 */
export class NativeEngine extends EventEmitter implements Engine {
  readonly kind = 'native' as const
  private proc: ChildProcessWithoutNullStreams
  private nextId = 1
  private pending = new Map<number, Pending>()
  private closed = false

  constructor(exePath: string, args: string[] = []) {
    super()
    const cmd = engineSpawn(exePath, args)
    this.proc = spawn(cmd.command, cmd.args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: cmd.env })
    const rl = createInterface({ input: this.proc.stdout })
    rl.on('line', (line) => this.onLine(line))
    this.proc.stderr.on('data', (d) => console.error('[engine]', String(d).trimEnd()))
    this.proc.on('exit', (code) => {
      for (const p of this.pending.values()) {
        clearTimeout(p.timer)
        p.reject(new Error(`engine exited (${code})`))
      }
      this.pending.clear()
      if (!this.closed) this.emit('crashed')
    })
    this.proc.on('error', (e) => {
      console.error('[engine] spawn error', e)
      if (!this.closed) this.emit('crashed')
    })
  }

  private onLine(line: string): void {
    let msg: any
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    if (typeof msg.id === 'number') {
      const p = this.pending.get(msg.id)
      if (!p) return
      this.pending.delete(msg.id)
      clearTimeout(p.timer)
      msg.ok === false ? p.reject(new Error(msg.error ?? 'engine error')) : p.resolve(msg)
    } else if (msg.event === 'levels') this.emit('levels', msg.v ?? {})
    else if (msg.event === 'lost') this.emit('lost', String(msg.stripId))
    else if (msg.event === 'panel') this.emit('panel', String(msg.stripId), String(msg.slot), String(msg.extra ?? ''))
    else if (msg.event === 'panelClosed') this.emit('panelClosed', String(msg.stripId), String(msg.slot))
  }

  private request(cmd: string, ...args: string[]): Promise<any> {
    return this.requestWithTimeout(20000, cmd, ...args)
  }

  private requestWithTimeout(timeoutMs: number, cmd: string, ...args: string[]): Promise<any> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++
      const clean = args.map((a) => String(a).replace(/[\t\r\n]/g, ' '))
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`engine did not answer "${cmd}"`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.proc.stdin.write([String(id), cmd, ...clean].join('\t') + '\n')
    })
  }

  async devices(): Promise<PhysicalDevice[]> {
    return (await this.request('devices')).devices as PhysicalDevice[]
  }

  async listen(o: ListenOptions): Promise<void> {
    // latency 0 = engine default; the backend goes last, so an older engine just plays on the WASAPI output
    await this.request('listen', o.stripId, o.sourceId, o.sourceIsCapture ? '1' : '0', o.targetId, '0', o.asio ? 'asio' : 'wasapi')
  }

  async setListenVolume(stripId: string, db: number): Promise<void> {
    const gain = db <= -60 ? 0 : Math.pow(10, db / 20)
    await this.request('listenvolume', stripId, gain.toFixed(5))
  }

  async asioDrivers(): Promise<string[]> {
    const r = await this.request('asiodrivers')
    return Array.isArray(r.drivers) ? r.drivers.map(String) : []
  }

  async unlisten(stripId: string): Promise<void> {
    await this.request('unlisten', stripId)
  }

  async apoStatus(endpointId: string): Promise<ApoStatus> {
    const r = await this.request('apostatus', endpointId)

    return {
      registered: !!r.registered,
      audioDgOk: !!r.audioDgOk,
      installed: !!r.installed,
      needsRepair: !!r.needsRepair,
      configPath: String(r.configPath ?? '')
    }
  }

  // The engine answers only after the elevated helper is done: the UAC prompt (waits for the user), registering the
  // DLL and restarting the Windows audio service. That takes far longer than the 20 s of an ordinary request, and
  // the helper itself waits up to 180 s, so allow a bit more than that.
  async apoInstall(endpointId: string, configDir: string): Promise<void> {
    await this.requestWithTimeout(APO_TIMEOUT_MS, 'apoinstall', endpointId, configDir)
  }

  async apoUninstall(endpointId: string): Promise<void> {
    await this.requestWithTimeout(APO_TIMEOUT_MS, 'apouninstall', endpointId)
  }

  async openPanel(o: PanelOptions): Promise<void> {
    await this.request(
      'panel',
      o.stripId,
      o.slotKey,
      o.library,
      o.extra,
      o.owner,
      o.sourceId,
      o.sourceIsCapture ? '1' : '0',
      o.listenId ?? '' // last, so an older engine simply ignores it
    )
  }

  async closePanel(stripId: string, slotKey: string): Promise<void> {
    await this.request('closepanel', stripId, slotKey)
  }

  dispose(): void {
    this.closed = true
    try {
      this.proc.stdin.write('0\tquit\n')
    } catch {
      /* already gone */
    }
    setTimeout(() => this.proc.kill(), 1500).unref()
  }
}
