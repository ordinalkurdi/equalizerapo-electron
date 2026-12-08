import { EventEmitter } from 'node:events'
import type { AppState, AssignResult, EngineStatus, Strip } from '../shared/types'
import type { Engine, PoolEndpoint } from './engine/Engine'
import { Store } from './store'

/**
 * Owns the strip <-> driver endpoint assignment and keeps the engine running for every strip that has a device.
 * Events: 'status' (EngineStatus), 'message' (string), 'levels' (Record<string, number>), 'assigned' (stripId, virtualId)
 */
export class Controller extends EventEmitter {
  private strips: Strip[] = []
  private lastStatus = ''

  constructor(
    private engine: Engine,
    private store: Store
  ) {
    super()
    this.attach(engine)
  }

  private attach(engine: Engine): void {
    engine.on('levels', (l) => this.emit('levels', l))
    engine.on('lost', (stripId: string) => void this.restart(stripId))
    engine.on('panel', (id: string, slot: number, extra: string) => this.emit('panel', id, slot, extra))
    engine.on('panelClosed', (id: string, slot: number) => this.emit('panelClosed', id, slot))
    engine.on('crashed', () => this.emit('message', 'The audio engine stopped unexpectedly.'))
  }

  setStrips(strips: Strip[]): void {
    this.strips = strips
  }

  async devices() {
    const pool = new Set((await this.engine.pool()).map((p) => p.id))
    return (await this.engine.devices()).filter((d) => !pool.has(d.id))
  }

  async status(): Promise<EngineStatus> {
    let pool: PoolEndpoint[] = []
    try {
      pool = await this.engine.pool()
    } catch {
      /* engine not reachable */
    }
    const used = new Set(this.strips.filter((s) => s.physicalId).map((s) => s.virtualId))
    const poolFree = pool.filter((e) => !used.has(e.id)).length
    return {
      engine: this.engine.kind,
      driverInstalled: pool.length > 0,
      poolTotal: pool.length,
      poolFree,
      message: pool.length === 0 ? 'Virtual audio driver not installed' : ''
    }
  }

  async pollStatus(): Promise<void> {
    const s = await this.status()
    const key = JSON.stringify(s)
    if (key !== this.lastStatus) {
      this.lastStatus = key
      this.emit('status', s)
    }
  }

  /**
   * Microphones work like the original Equalizer APO: the APO is installed on the real capture device and reads
   * <data dir>/apo/config.txt, which includes the config of every microphone strip behind a "Device:" line.
   */
  private async assignInput(strip: Strip): Promise<AssignResult> {
    this.store.writeConfig(strip)
    this.store.writeApoConfig(this.strips.some((s) => s.id === strip.id) ? this.strips : [...this.strips, strip])
    try {
      const st = await this.engine.apoStatus(strip.physicalId)
      const same = (a: string, b: string): boolean => a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase()
      if (!st.registered || !st.audioDgOk || !st.installed || !same(st.configPath, this.store.apoDir)) {
        this.emit('message', 'Installing the microphone effect - please allow the administrator prompt...')
        await this.engine.apoInstall(strip.physicalId, this.store.apoDir)
      }
      return { ok: true, apo: true }
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    }
  }

  async assign(strip: Strip): Promise<AssignResult> {
    await this.release(strip.id)
    if (!strip.physicalId) return { ok: true }
    if (strip.kind === 'input') return this.assignInput(strip)

    let pool: PoolEndpoint[]
    try {
      pool = await this.engine.pool()
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    }
    if (pool.length === 0) return { ok: false, error: 'The virtual audio driver (EapoVad) is not installed.' }

    const usedByOthers = new Set(this.strips.filter((s) => s.id !== strip.id && s.virtualId).map((s) => s.virtualId))
    let chosen = pool.find((e) => e.id === strip.virtualId)
    if (!chosen) chosen = pool.find((e) => !usedByOthers.has(e.id))
    if (!chosen) return { ok: false, error: `All ${pool.length} virtual endpoints of the driver are in use.` }

    this.store.writeConfig(strip)
    try {
      const r = await this.engine.start({
        stripId: strip.id,
        kind: strip.kind,
        physicalId: strip.physicalId,
        physicalName: strip.physicalName,
        virtualId: chosen.id,
        virtualName: strip.name,
        configPath: this.store.configPath(strip),
        latencyMs: strip.latencyMs
      })
      return { ok: true, virtualId: chosen.id, renamed: r.renamed }
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    }
  }

  async openPanel(stripId: string, slot: number, library: string, extra: string): Promise<void> {
    await this.engine.openPanel(stripId, slot, library, extra)
  }

  async closePanel(stripId: string, slot: number): Promise<void> {
    await this.engine.closePanel(stripId, slot)
  }

  async release(stripId: string): Promise<void> {
    try {
      await this.engine.stop(stripId)
    } catch {
      /* not running */
    }
  }

  /** start the streams of all saved strips (app start) */
  async restoreAll(): Promise<void> {
    for (const s of this.strips) {
      if (!s.physicalId) continue
      const r = await this.assign(s)
      if (r.ok && r.virtualId) this.emit('assigned', s.id, r.virtualId)
      else if (r.ok && r.apo) continue
      else if (!r.ok) this.emit('message', `"${s.name}": ${r.error}`)
    }
  }

  private async restart(stripId: string): Promise<void> {
    const s = this.strips.find((x) => x.id === stripId)
    if (!s) return
    this.emit('message', `An audio device of "${s.name}" changed, reconnecting...`)
    await new Promise((r) => setTimeout(r, 1500))
    const r = await this.assign(s)
    this.emit('message', r.ok ? `"${s.name}" reconnected.` : `"${s.name}": ${r.error}`)
  }

  dispose(): void {
    this.engine.dispose()
  }
}

export type { AppState }
