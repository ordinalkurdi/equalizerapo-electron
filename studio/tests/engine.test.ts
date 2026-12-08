import { mkdtempSync } from 'node:fs'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Controller } from '../src/main/controller'
import { MockEngine } from '../src/main/engine/MockEngine'
import { NativeEngine } from '../src/main/engine/NativeEngine'
import type { Engine, PoolEndpoint } from '../src/main/engine/Engine'
import { Store } from '../src/main/store'
import { changedName, newStrip } from '../src/shared/effects'

const tmp = (): Store => new Store(mkdtempSync(join(tmpdir(), 'studio-')))
const outputStrip = (i: number, id: string, physicalId = 'out-speakers') => {
  const s = newStrip(i, id)
  s.physicalId = physicalId
  s.physicalName = 'Speakers'
  s.name = changedName('Speakers')
  return s
}

describe('NativeEngine (line protocol)', () => {
  it('lists devices and the driver pool, starts and stops', async () => {
    const e = new NativeEngine(join(__dirname, 'fake-engine.cjs'))
    try {
      expect((await e.devices()).map((d) => d.id)).toContain('o1')
      expect((await e.pool()).map((p) => p.id)).toEqual(['drv1', 'drv2'])
      const levels = new Promise<Record<string, number>>((res) => e.once('levels', res))
      expect(await e.start({ stripId: 's1', kind: 'output', physicalId: 'o1', physicalName: 'Speakers', virtualId: 'drv1', virtualName: 'x', configPath: 'c' })).toEqual({ renamed: true })
      expect(await levels).toEqual({ s1: 0.5 })
      await e.stop('s1')
    } finally {
      e.dispose()
    }
  })
  it('turns an engine error into a rejected promise, and reports lost devices', async () => {
    const e = new NativeEngine(join(__dirname, 'fake-engine.cjs'))
    try {
      await expect(e.start({ stripId: 's1', kind: 'output', physicalId: 'o1', physicalName: 'S', virtualId: 'bad', virtualName: 'x', configPath: 'c' })).rejects.toThrow('Virtual device not found')
      const lost = new Promise<string>((res) => e.once('lost', res))
      await e.start({ stripId: 'lost-me', kind: 'output', physicalId: 'o1', physicalName: 'S', virtualId: 'drv1', virtualName: 'x', configPath: 'c' })
      expect(await lost).toBe('lost-me')
    } finally {
      e.dispose()
    }
  })
})

describe('NativeEngine APO commands', () => {
  it('status, install and a refused install', async () => {
    const e = new NativeEngine(join(__dirname, 'fake-engine.cjs'))
    try {
      expect(await e.apoStatus('installed')).toEqual({ registered: true, audioDgOk: true, installed: true, configPath: 'C:\\cfg' })
      expect((await e.apoStatus('other')).installed).toBe(false)
      await e.apoInstall('dev', 'C:\\cfg')
      await e.apoUninstall('dev')
      await expect(e.apoInstall('refused', 'C:\\cfg')).rejects.toThrow('Administrator permission')
    } finally {
      e.dispose()
    }
  })
})

describe('plug-in panel', () => {
  it('opens a panel, forwards state changes and closing, reports errors', async () => {
    const e = new NativeEngine(join(__dirname, 'fake-engine.cjs'))
    try {
      const state = new Promise<unknown[]>((res) => e.once('panel', (...a) => res(a)))
      const closed = new Promise<unknown[]>((res) => e.once('panelClosed', (...a) => res(a)))
      await e.openPanel('s1', 2, 'C:\\VST3\\Comp.vst3', '')
      expect(await state).toEqual(['s1', 2, 'ChunkData "abc"'])
      expect(await closed).toEqual(['s1', 2])
      await expect(e.openPanel('s1', 0, '', '')).rejects.toThrow('No plug-in file selected')
      await e.closePanel('s1', 2)
    } finally {
      e.dispose()
    }
  })
  it('the controller passes the events on', async () => {
    const c = new Controller(new MockEngine(), tmp())
    const got = new Promise<unknown[]>((res) => c.once('panel', (...a) => res(a)))
    await c.openPanel('s1', 1, 'x.vst3', '')
    expect(await got).toEqual(['s1', 1, expect.stringContaining('ChunkData')])
    await expect(c.openPanel('s1', 1, '  ', '')).rejects.toThrow()
    c.dispose()
  })
})

describe('Controller', () => {
  it('assigns different driver endpoints to different strips and writes the config', async () => {
    const store = tmp()
    const c = new Controller(new MockEngine(), store)
    const a = outputStrip(0, 'a')
    const b = outputStrip(1, 'b', 'out-headphones')
    c.setStrips([a, b])
    const ra = await c.assign(a)
    expect(ra.ok).toBe(true)
    a.virtualId = ra.virtualId!
    const rb = await c.assign(b)
    expect(rb.ok).toBe(true)
    expect(rb.virtualId).not.toBe(ra.virtualId)
    expect(readFileSync(store.configPath(a), 'utf8')).toContain('Preamp: 0 dB')
    // a strip keeps its endpoint when it is assigned again
    expect((await c.assign(a)).virtualId).toBe(ra.virtualId)
    c.dispose()
  })
  it('explains missing driver and a full pool', async () => {
    const store = tmp()
    const none = new MockEngine()
    none.pool = async (): Promise<PoolEndpoint[]> => []
    const c1 = new Controller(none, store)
    expect((await c1.assign(outputStrip(0, 'a'))).error).toMatch(/not installed/)
    expect((await c1.status()).driverInstalled).toBe(false)
    c1.dispose()

    const c2 = new Controller(new MockEngine(), store)

    const strips = Array.from({ length: 9 }, (_, i) => outputStrip(i, `s${i}`))
    c2.setStrips(strips)
    const results: boolean[] = []
    for (const s of strips) {
      const r = await c2.assign(s)
      if (r.ok) s.virtualId = r.virtualId!
      results.push(r.ok)
    }
    expect(results.filter(Boolean)).toHaveLength(8) // the pool has 8 endpoints
    c2.dispose()
  })
})

describe('microphones (APO, like the original Equalizer APO)', () => {
  const GUID = '{12345678-1234-1234-1234-1234567890ab}'
  const mic = (id: string, physicalId = `{0.0.1.00000000}.${GUID}`) => {
    const s = newStrip(0, id)
    s.kind = 'input'
    s.physicalId = physicalId
    s.physicalName = 'Microphone (Test)'
    s.volumeDb = 4.5
    return s
  }

  it('installs the APO once, writes the per-microphone config and the Device: block', async () => {
    const store = tmp()
    const engine = new MockEngine()
    let installs = 0
    const original = engine.apoInstall.bind(engine)
    engine.apoInstall = async (id: string, dir: string) => {
      installs++
      return original(id, dir)
    }
    const c = new Controller(engine, store)
    const m = mic('m1')
    c.setStrips([m])
    store.save({ strips: [m], selected: 'm1' })

    const r = await c.assign(m)
    expect(r).toMatchObject({ ok: true, apo: true })
    expect(installs).toBe(1)
    // the strip config is below the APO folder, so the APO's file watcher sees every change
    expect(store.configPath(m)).toContain(join(store.apoDir, 'devices', 'm1'))
    expect(readFileSync(store.configPath(m), 'utf8')).toContain('Preamp: 4.5 dB')
    const apo = readFileSync(join(store.apoDir, 'config.txt'), 'utf8')
    expect(apo).toContain(`Device: ${GUID}`)
    expect(apo).toContain(`Include: ${store.configPath(m)}`)
    expect(apo.trim().endsWith('Device: all')).toBe(true)

    // second time: already installed for this config folder, no new administrator prompt
    expect((await c.assign(m)).ok).toBe(true)
    expect(installs).toBe(1)
    c.dispose()
  })

  it('reports a refused administrator prompt as an error', async () => {
    const engine = new MockEngine()
    engine.apoInstall = async () => {
      throw new Error('Administrator permission is needed to install the microphone effect and was not granted.')
    }
    const c = new Controller(engine, tmp())
    const m = mic('m2')
    c.setStrips([m])
    expect((await c.assign(m)).error).toMatch(/Administrator permission/)
    c.dispose()
  })

  it('output strips are not part of the APO config', () => {
    const store = tmp()
    const out = outputStrip(0, 'o1')
    store.save({ strips: [out, mic('m3')], selected: 'o1' })
    const apo = readFileSync(join(store.apoDir, 'config.txt'), 'utf8')
    expect(apo).toContain('Device: ' + GUID)
    expect(apo).not.toContain('o1')
  })
})

describe('Store', () => {
  it('round-trips state and presets', () => {
    const store = tmp()
    const s = outputStrip(0, 'a')
    s.slots[0] = { type: 'delay', enabled: true, value: 5, unit: 'ms' }
    store.save({ strips: [s], selected: 'a' })
    const back = store.load()
    expect(back.strips[0].slots[0]).toEqual(s.slots[0])
    expect(back.strips[0].slots).toHaveLength(10)
    expect(store.savePreset('Bass: boost*', s)).toBe(true) // forbidden characters are removed
    expect(store.presets()).toEqual(['Bass boost'])
    expect(store.loadPreset('Bass boost')?.slots[0]).toEqual(s.slots[0])
    expect(store.loadPreset('nope')).toBeNull()
  })
})

export type { Engine }
