import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Controller } from '../src/main/controller'
import { MockEngine } from '../src/main/engine/MockEngine'
import { engineSpawn, NativeEngine } from '../src/main/engine/NativeEngine'
import { Store } from '../src/main/store'
import { newStrip } from '../src/shared/effects'

const GUID = '{12345678-1234-1234-1234-1234567890ab}'
const tmp = (): Store => new Store(mkdtempSync(join(tmpdir(), 'studio-')))
const strip = (id: string, kind: 'output' | 'input' = 'output', physicalId = `{0.0.0.00000000}.${GUID}`) => {
  const s = newStrip(0, id)
  s.kind = kind
  s.physicalId = physicalId
  s.physicalName = kind === 'input' ? 'Microphone (Test)' : 'Speakers (Test)'
  s.name = s.physicalName
  s.volumeDb = 4.5
  return s
}

describe('NativeEngine (line protocol)', () => {
  it('starts script engines through Node (Windows cannot spawn a .cjs file directly)', () => {
    const script = join(__dirname, 'fake-engine.cjs')
    expect(engineSpawn(script)).toEqual({
      command: process.execPath,
      args: [script],
      env: expect.objectContaining({ ELECTRON_RUN_AS_NODE: '1' })
    })
    const exe = 'C:\\Program Files\\EqualizerAPO\\eapo-engine.exe'
    expect(engineSpawn(exe)).toEqual({ command: exe, args: [] })
    expect(engineSpawn(exe, ['--flag'])).toEqual({ command: exe, args: ['--flag'] })
  })

  it('lists devices, listens and stops', async () => {
    const e = new NativeEngine(join(__dirname, 'fake-engine.cjs'))
    try {
      expect((await e.devices()).map((d) => d.id)).toEqual(['o1', 'o2', 'i1'])
      const levels = new Promise<Record<string, number>>((res) => e.once('levels', res))
      await e.listen({ stripId: 's1', sourceId: 'i1', sourceIsCapture: true, targetId: 'o1' })
      expect(await levels).toEqual({ s1: 0.5 })
      await e.unlisten('s1')
    } finally {
      e.dispose()
    }
  })
  it('rejects feedback, and reports a lost device', async () => {
    const e = new NativeEngine(join(__dirname, 'fake-engine.cjs'))
    try {
      await expect(e.listen({ stripId: 's1', sourceId: 'o1', sourceIsCapture: false, targetId: 'o1' })).rejects.toThrow('feed back')
      const lost = new Promise<string>((res) => e.once('lost', res))
      await e.listen({ stripId: 'lost-me', sourceId: 'o1', sourceIsCapture: false, targetId: 'o2' })
      expect(await lost).toBe('lost-me')
    } finally {
      e.dispose()
    }
  })
  it('lists ASIO drivers and listens on one (no feedback check: it is not a Windows output)', async () => {
    const e = new NativeEngine(join(__dirname, 'fake-engine.cjs'))
    try {
      expect(await e.asioDrivers()).toEqual(['Fake ASIO'])
      // the same id as the source would be refused on WASAPI, but an ASIO driver name is not a device id
      await e.listen({ stripId: 's1', sourceId: 'o1', sourceIsCapture: false, targetId: 'o1', asio: true })
      await expect(e.listen({ stripId: 's1', sourceId: 'o1', sourceIsCapture: false, targetId: 'missing-driver', asio: true })).rejects.toThrow('not installed')
    } finally {
      e.dispose()
    }
  })
  it('changes the listen volume live (dB -> linear gain, -60 = mute)', async () => {
    const e = new NativeEngine(join(__dirname, 'fake-engine.cjs'))
    try {
      await expect(e.setListenVolume('s1', 0)).resolves.toBeUndefined()
      await expect(e.setListenVolume('s1', -6)).resolves.toBeUndefined()
      await expect(e.setListenVolume('s1', -60)).resolves.toBeUndefined()
    } finally {
      e.dispose()
    }
  })
  it('APO status, install and a refused install', async () => {
    const e = new NativeEngine(join(__dirname, 'fake-engine.cjs'))
    try {
      expect(await e.apoStatus('installed')).toEqual({
        registered: true,
        audioDgOk: true,
        installed: true,
        needsRepair: false, // the engine reports whether Windows needs the APO reinstalled
        configPath: 'C:\\cfg'
      })
      expect((await e.apoStatus('other')).installed).toBe(false)
      await e.apoInstall('dev', 'C:\\cfg')
      await e.apoUninstall('dev')
      await expect(e.apoInstall('refused', 'C:\\cfg')).rejects.toThrow('Administrator permission')
    } finally {
      e.dispose()
    }
  })
  it('plug-in panel: state changes, closing and errors', async () => {
    const e = new NativeEngine(join(__dirname, 'fake-engine.cjs'))
    try {
      const state = new Promise<unknown[]>((res) => e.once('panel', (...a) => res(a)))
      const closed = new Promise<unknown[]>((res) => e.once('panelClosed', (...a) => res(a)))
      await e.openPanel({ stripId: 's1', slotKey: 'u42', library: 'C:\\VST3\\Comp.vst3', extra: '', owner: '1234', sourceId: 'o1', sourceIsCapture: false })
      // the slot is identified by its uid, the owner window and the audio source are passed to the engine
      expect(await state).toEqual(['s1', 'u42', 'ChunkData "abc" owner=1234 source=o1 capture=0'])
      expect(await closed).toEqual(['s1', 'u42'])
      await expect(e.openPanel({ stripId: 's1', slotKey: 'u1', library: '', extra: '', owner: '', sourceId: '', sourceIsCapture: false })).rejects.toThrow('No plug-in file selected')
      await e.closePanel('s1', 'u42')
    } finally {
      e.dispose()
    }
  })
})

describe('Controller: effects through the Windows APO', () => {
  it.each(['output', 'input'] as const)('installs the APO once for a %s device and writes the configs', async (kind) => {
    const store = tmp()
    const engine = new MockEngine()
    let installs = 0
    const original = engine.apoInstall.bind(engine)
    engine.apoInstall = async (id: string, dir: string) => {
      installs++
      return original(id, dir)
    }
    const c = new Controller(engine, store)
    const s = strip('s1', kind)
    c.setStrips([s])
    store.save({ strips: [s], selected: 's1' })

    expect(await c.assign(s)).toEqual({ ok: true })
    expect(installs).toBe(1)
    // the strip config is below the APO folder, so the APO's file watcher sees every change
    expect(store.configPath(s)).toContain(join(store.apoDir, 'devices', 's1'))
    expect(readFileSync(store.configPath(s), 'utf8')).toContain('Preamp: 4.5 dB')
    const apo = readFileSync(join(store.apoDir, 'config.txt'), 'utf8')
    expect(apo).toContain(`Device: ${GUID}`)
    expect(apo).toContain(`Include: ${store.configPath(s)}`)
    expect(apo.trim().endsWith('Device: all')).toBe(true)

    // second time: already installed for this config folder, no new administrator prompt
    expect((await c.assign(s)).ok).toBe(true)
    expect(installs).toBe(1)
    c.dispose()
  })

  it('every strip with a device gets its own Device: block', () => {
    const store = tmp()
    store.save({ strips: [strip('a', 'output', `{0.0.0.00000000}.{aaaaaaaa-1234-1234-1234-1234567890ab}`), strip('b', 'input', `{0.0.1.00000000}.{bbbbbbbb-1234-1234-1234-1234567890ab}`), newStrip(2, 'empty')], selected: 'a' })
    const apo = readFileSync(join(store.apoDir, 'config.txt'), 'utf8')
    expect(apo).toContain('Device: {aaaaaaaa-1234-1234-1234-1234567890ab}')
    expect(apo).toContain('Device: {bbbbbbbb-1234-1234-1234-1234567890ab}')
    expect(apo).not.toContain('empty')
  })

  it('reports a refused administrator prompt as an error', async () => {
    const engine = new MockEngine()
    engine.apoInstall = async () => {
      throw new Error('Administrator permission is needed to install the effect and was not granted.')
    }
    const c = new Controller(engine, tmp())
    const s = strip('s2')
    c.setStrips([s])
    expect((await c.assign(s)).error).toMatch(/Administrator permission/)
    c.dispose()
  })

  it('feeds plug-in windows from the strip source, never from the Listen output', async () => {
    const engine = new MockEngine()
    const c = new Controller(engine, tmp())
    const s = strip('s1')
    s.listenId = 'out-headphones'
    s.listenName = 'Headphones (USB DAC)'
    c.setStrips([s])
    const seen: { sourceId: string; listenId?: string }[] = []
    engine.openPanel = async (o) => {
      seen.push(o)
    }
    // a stale renderer state that points at the Listen output is corrected by the controller
    await c.openPanel({
      stripId: 's1',
      slotKey: 'u1',
      library: 'C:\\VST3\\Comp.vst3',
      extra: '',
      owner: '0',
      sourceId: 'out-headphones',
      sourceIsCapture: false
    })
    expect(seen).toHaveLength(1)
    expect(seen[0].sourceId).toBe(s.physicalId)
    expect(seen[0].listenId).toBe('out-headphones')
    c.dispose()
  })

  it('clearing the device only rewrites the APO config', async () => {
    const store = tmp()
    const c = new Controller(new MockEngine(), store)
    const s = strip('s3')
    c.setStrips([s])
    store.save({ strips: [s], selected: 's3' })
    s.physicalId = ''
    c.setStrips([s])
    expect(await c.assign(s)).toEqual({ ok: true })
    expect(readFileSync(join(store.apoDir, 'config.txt'), 'utf8')).not.toContain('Device: {')
    c.dispose()
  })

  it('installs the APO on a device that is added while the app runs', async () => {
    const engine = new MockEngine()
    const NEW = `{0.0.0.00000000}.{dddddddd-1234-1234-1234-1234567890ab}`
    let devices = [{ id: `{0.0.0.00000000}.${GUID}`, name: 'Speakers (Test)', kind: 'output' as const }]
    engine.devices = async () => devices
    const installs: string[] = []
    engine.apoInstall = async (id: string) => {
      installs.push(id)
    }
    const c = new Controller(engine, tmp())
    const s = strip('s4')
    c.setStrips([s])
    const changed: string[][] = []
    c.on('devices', (list) => changed.push(list.map((d) => d.id)))

    await c.pollStatus() // first look only records the devices
    expect(installs).toEqual([])

    devices = [...devices, { id: NEW, name: 'Headphones (Plugged in)', kind: 'output' as const }]
    const s2 = strip('s5', 'output', NEW)
    s2.physicalName = 'Headphones (Plugged in)'
    c.setStrips([s, s2])
    await c.pollStatus()

    expect(changed).toHaveLength(1)
    expect(installs).toEqual([NEW]) // only the newly added device
    c.dispose()
  })

  it('tries a device only once per run, so a refused prompt does not loop', async () => {
    const engine = new MockEngine()
    const NEW = `{0.0.0.00000000}.{eeeeeeee-1234-1234-1234-1234567890ab}`
    let devices = [{ id: `{0.0.0.00000000}.${GUID}`, name: 'Speakers (Test)', kind: 'output' as const }]
    engine.devices = async () => devices
    let installs = 0
    engine.apoInstall = async () => {
      installs++
      throw new Error('Administrator permission is needed to install the effect and was not granted.')
    }
    const c = new Controller(engine, tmp())
    c.setStrips([strip('s6', 'output', NEW)])
    await c.pollStatus()

    devices = [...devices, { id: NEW, name: 'Headphones', kind: 'output' as const }]
    await c.pollStatus()
    await c.pollStatus()
    expect(installs).toBe(1)
    c.dispose()
  })

  it('applies every strip device at startup, one after the other', async () => {
    const store = tmp()
    const engine = new MockEngine()
    const installs: string[] = []
    const original = engine.apoInstall.bind(engine)
    engine.apoInstall = async (id: string, dir: string) => {
      installs.push(id)
      return original(id, dir)
    }
    const a = strip('start-a', 'output', 'out-speakers')
    const b = strip('start-b', 'output', 'out-headphones')
    const m = strip('start-m', 'input', 'in-mic')
    const empty = newStrip(3, 'start-empty')
    store.save({ strips: [a, b, m, empty], selected: 'start-a' })

    const c = new Controller(engine, store)
    c.setStrips([a, b, m, empty])
    const result = await c.applyAll()

    expect(result).toEqual({ total: 3, applied: 3, failed: 0 })
    expect(installs.sort()).toEqual(['in-mic', 'out-headphones', 'out-speakers'])
    // the empty strip has no device and must not be touched
    expect(readFileSync(join(store.apoDir, 'config.txt'), 'utf8')).not.toContain('start-empty')
    c.dispose()
  })

  it('startup auto-apply can be turned off; the saved configs are still written', async () => {
    const store = tmp()
    const engine = new MockEngine()
    let installs = 0
    const original = engine.apoInstall.bind(engine)
    engine.apoInstall = async (id: string, dir: string) => {
      installs++
      return original(id, dir)
    }
    const s = strip('manual-a', 'output', 'out-speakers')
    store.save({ strips: [s], selected: 'manual-a' })

    const c = new Controller(engine, store)
    c.setStrips([s])
    c.setAutoApplyOnStart(false)
    await c.restoreAll()
    expect(installs).toBe(0)
    expect((await engine.apoStatus('out-speakers')).installed).toBe(false)
    expect(readFileSync(store.configPath(s), 'utf8')).toContain('Preamp: 4.5 dB')

    c.setAutoApplyOnStart(true)
    await c.restoreAll()
    expect(installs).toBe(1)
    c.dispose()
  })

  it('one refused device does not stop the startup apply', async () => {
    const store = tmp()
    const engine = new MockEngine()
    const original = engine.apoInstall.bind(engine)
    engine.apoInstall = async (id: string, dir: string) => {
      if (id === 'out-headphones') throw new Error('Administrator permission is needed and was not granted.')
      return original(id, dir)
    }
    const a = strip('mix-a', 'output', 'out-speakers')
    const b = strip('mix-b', 'output', 'out-headphones')
    store.save({ strips: [a, b], selected: 'mix-a' })

    const c = new Controller(engine, store)
    c.setStrips([a, b])
    const messages: string[] = []
    c.on('message', (m) => messages.push(m))
    const result = await c.applyAll()

    expect(result).toEqual({ total: 2, applied: 1, failed: 1 })
    expect(messages.some((m) => m.includes('Administrator permission'))).toBe(true)
    expect((await engine.apoStatus('out-speakers')).installed).toBe(true)
    c.dispose()
  })
})

describe('Controller: listen', () => {
  it('starts, stops and reports levels; refuses to feed a device back into itself', async () => {
    const c = new Controller(new MockEngine(), tmp())
    const levels = new Promise<Record<string, number>>((res) => c.once('levels', (l) => Object.keys(l).length && res(l)))
    const s = strip('l1', 'output', 'out-speakers')
    s.listenId = 'out-headphones'
    expect(await c.listen(s)).toEqual({ ok: true })
    expect(Object.keys(await levels)).toEqual(['l1'])

    s.listenId = 'out-speakers' // the same device
    expect((await c.listen(s)).error).toMatch(/feed back/)

    s.listenId = ''
    expect(await c.listen(s)).toEqual({ ok: true }) // off
    c.dispose()
  })
  it('a microphone can be listened to on any output', async () => {
    const c = new Controller(new MockEngine(), tmp())
    const m = strip('l2', 'input', 'in-mic')
    m.listenId = 'out-speakers'
    expect(await c.listen(m)).toEqual({ ok: true })
    c.dispose()
  })
  it('listens directly on an ASIO driver when the strip says so', async () => {
    const c = new Controller(new MockEngine(), tmp())
    expect(await c.asioDrivers()).toContain('ASIO4ALL v2')
    const s = strip('l3', 'output', 'out-speakers')
    s.listenId = 'ASIO4ALL v2'
    s.listenAsio = true
    expect(await c.listen(s)).toEqual({ ok: true })
    s.listenAsio = false // the same name as a Windows output id would be unknown, but the feedback rule only guards real devices
    s.listenId = 'out-speakers'
    expect((await c.listen(s)).error).toMatch(/feed back/)
    c.dispose()
  })
  it('sends the strip\'s listen volume when listening starts, and changes it live', async () => {
    const calls: [string, number][] = []
    const eng = new MockEngine()
    eng.setListenVolume = async (id: string, db: number) => void calls.push([id, db])
    const c = new Controller(eng, tmp())
    const s = strip('l4', 'input', 'in-mic')
    s.listenId = 'out-speakers'
    s.listenVolumeDb = -12
    expect(await c.listen(s)).toEqual({ ok: true })
    expect(calls).toEqual([['l4', -12]])
    await c.setListenVolume('l4', -3)
    expect(calls[1]).toEqual(['l4', -3])
    c.dispose()
  })
  it('plug-in panel events are passed on', async () => {
    const c = new Controller(new MockEngine(), tmp())
    const got = new Promise<unknown[]>((res) => c.once('panel', (...a) => res(a)))
    const req = { stripId: 's1', slotKey: 'u7', library: 'x.vst3', extra: '', owner: '', sourceId: 'in-mic', sourceIsCapture: true }
    await c.openPanel(req)
    expect(await got).toEqual(['s1', 'u7', expect.stringContaining('ChunkData')])
    await expect(c.openPanel({ ...req, library: '  ' })).rejects.toThrow()
    c.dispose()
  })
})

describe('Store', () => {
  it('files from older versions get slot uids, and presets get fresh ones', () => {
    const store = tmp()
    const s = strip('a')
    store.save({ strips: [s], selected: 'a' })
    const file = join(store.dir, 'studio.json')
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    for (const sl of raw.strips[0].slots) delete sl.uid // as written by an older version
    writeFileSync(file, JSON.stringify(raw))
    const uids = store.load().strips[0].slots.map((x) => x.uid)
    expect(uids.every(Boolean)).toBe(true)
    expect(new Set(uids).size).toBe(10)

    s.slots[0] = { type: 'delay', enabled: true, uid: 'keep-me', value: 5, unit: 'ms' }
    store.savePreset('P', s)
    expect(store.loadPreset('P')?.slots[0].uid).not.toBe('keep-me') // a preset must not share uids with a strip
  })

  it('writes the APO config only when the text changed (the APO reloads on every write)', () => {
    const store = tmp()
    const s = strip('w1')
    store.save({ strips: [s], selected: 'w1' })
    const file = store.configPath(s)
    const apo = join(store.apoDir, 'config.txt')
    const before = { file: readFileSync(file, 'utf8'), apo: readFileSync(apo, 'utf8') }
    // atomicWrite() renames a new file over the old one, so an unchanged save keeps the inode
    const ticks = { file: statSync(file).ino, apo: statSync(apo).ino }

    store.save({ strips: [s], selected: 'w1' })
    expect(statSync(file).ino).toBe(ticks.file)
    expect(statSync(apo).ino).toBe(ticks.apo)

    s.volumeDb = 1.5 // a real change is written
    store.save({ strips: [s], selected: 'w1' })
    expect(statSync(file).ino).not.toBe(ticks.file)
    expect(readFileSync(file, 'utf8')).toContain('Preamp: 1.5 dB')
    expect(readFileSync(apo, 'utf8')).toBe(before.apo)
  })

  it('round-trips state and presets, and fills fields that older files do not have', () => {
    const store = tmp()
    const s = strip('a')
    s.slots[0] = { type: 'delay', enabled: true, uid: 'd1', value: 5, unit: 'ms' }
    store.save({ strips: [s], selected: 'a' })
    const back = store.load()
    expect(back.strips[0].slots[0]).toEqual(s.slots[0])
    expect(back.strips[0].slots).toHaveLength(10)
    expect(back.strips[0].listenId).toBe('')
    expect(store.savePreset('Bass: boost*', s)).toBe(true) // forbidden characters are removed
    expect(store.presets()).toEqual(['Bass boost'])
    expect(store.loadPreset('Bass boost')?.slots[0]).toMatchObject({ type: 'delay', enabled: true, value: 5, unit: 'ms' }) // (with a fresh uid)
    expect(store.loadPreset('nope')).toBeNull()
  })

  it('auto-applies on start unless it was turned off', () => {
    const store = tmp()
    store.save({ strips: [strip('a')], selected: 'a' })
    expect(store.load().autoApplyOnStart).toBe(true) // old files without the field
    store.save({ strips: [strip('a')], selected: 'a', autoApplyOnStart: false })
    expect(store.load().autoApplyOnStart).toBe(false)
  })
})
