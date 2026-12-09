import { EventEmitter } from 'node:events'
import type { ApoState, AssignResult, EngineStatus, PhysicalDevice, Strip } from '../shared/types'
import type { Engine, PanelOptions } from './engine/Engine'
import { Store } from './store'

const same = (a: string, b: string): boolean => a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase()

/**
 * Applies the strips to their real devices through the Equalizer APO (the way the original Equalizer APO works) and
 * runs the "listen" streams.
 * Events: 'status' (EngineStatus), 'message' (string), 'levels' (Record<string, number>), 'panel', 'panelClosed'
 */
export class Controller extends EventEmitter {
  private strips: Strip[] = []
  private crashed = false
  private lastStatus = ''
  private deviceKey = '' // ids of the devices seen last: '' = not looked yet
  private deviceIds = new Set<string>() // the ids themselves, to see what was just added
  private applyTried = new Set<string>() // endpoints we already installed for in this run (no UAC loops)

  constructor(
    private engine: Engine,
    private store: Store
  ) {
    super()
    engine.on('levels', (l) => this.emit('levels', l))
    engine.on('lost', (stripId: string) => void this.restartListen(stripId))
    engine.on('panel', (id: string, slotKey: string, extra: string) => this.emit('panel', id, slotKey, extra))
    engine.on('panelClosed', (id: string, slotKey: string) => this.emit('panelClosed', id, slotKey))
    engine.on('crashed', () => {
      this.crashed = true
      this.emit('message', 'The audio engine stopped unexpectedly.')
      void this.pollStatus()
    })
  }

  setStrips(strips: Strip[]): void {
    this.strips = strips
  }

  devices() {
    return this.engine.devices()
  }

  async status(): Promise<EngineStatus> {
    return { engine: this.engine.kind, message: this.crashed ? 'The audio engine stopped - restart the app' : '' }
  }

  async pollStatus(): Promise<void> {
    const s = await this.status()
    const key = JSON.stringify(s)
    if (key !== this.lastStatus) {
      this.lastStatus = key
      this.emit('status', s)
    }
    await this.watchDevices()
  }

  /**
   * Devices come and go while the app runs. A device that Windows has just added (or re-created with a new
   * endpoint id) has no Equalizer APO yet, so the effects of its strip would silently do nothing. Notice the
   * change, tell the window so its list is fresh, and install the APO where a strip points at a new device.
   */
  private async watchDevices(): Promise<void> {
    let list: PhysicalDevice[]
    try {
      list = await this.engine.devices()
    } catch {
      return // engine not up (yet)
    }
    const key = list.map((d) => d.id).sort().join('|')
    if (key === this.deviceKey) return
    const first = this.deviceKey === ''
    this.deviceKey = key

    const present = new Set(list.map((d) => d.id))
    const added = [...present].filter((id) => !this.deviceIds.has(id))
    this.deviceIds = present
    for (const id of [...this.applyTried]) if (!present.has(id)) this.applyTried.delete(id) // allow a retry later
    if (first) return // app start: restoreAll() applies everything already

    this.emit('devices', list)
    for (const s of this.strips) {
      if (!s.physicalId || !added.includes(s.physicalId) || this.applyTried.has(s.physicalId)) continue
      this.applyTried.add(s.physicalId)
      const r = await this.assign(s)
      this.emit('message', r.ok ? `Effects are active on the new device "${s.physicalName}".` : `"${s.name}": ${r.error}`)
    }
  }

  private withStrip(strip: Strip): Strip[] {
    return this.strips.some((s) => s.id === strip.id) ? this.strips : [...this.strips, strip]
  }

  /**
   * Like the original Equalizer APO: the APO is installed on the real device (playback or microphone) and reads
   * <data dir>/apo/config.txt, which includes the config of every strip behind a "Device:" line.
   */
  async assign(strip: Strip): Promise<AssignResult> {
    if (!strip.physicalId) {
      await this.release(strip.id)
      this.store.writeApoConfig(this.strips)
      return { ok: true }
    }
    this.store.writeConfig(strip)
    this.store.writeApoConfig(this.withStrip(strip))
    try {
      const st = await this.engine.apoStatus(strip.physicalId)

      const needsInstall =
        !st.registered ||
        !st.audioDgOk ||
        !st.installed ||
        st.needsRepair ||
        !same(st.configPath, this.store.apoDir)

      if (needsInstall) {
        this.emit(
          'message',
          `Installing or repairing Equalizer APO on "${strip.physicalName}"... Please allow the administrator prompt.`
        )

        await this.engine.apoInstall(
          strip.physicalId,
          this.store.apoDir
        )

        // Verify that Windows actually accepted the installation.
        const verified = await this.engine.apoStatus(strip.physicalId)

        if (
          !verified.registered ||
          !verified.audioDgOk ||
          !verified.installed ||
          verified.needsRepair ||
          !same(verified.configPath, this.store.apoDir)
        ) {
          throw new Error(
            `Equalizer APO installation could not be verified for "${strip.physicalName}".`
          )
        }
      }
      return { ok: true }
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    }
  }

  /**
   * What Windows does with this device right now. The window uses it to tell "the effects are in the signal"
   * from "the APO is missing / broken here", and offers the manual "Apply to APO" for the second case.
   */
  async apoState(physicalId: string): Promise<ApoState> {
    if (!physicalId) return { ready: false, applied: false, needsRepair: false }
    try {
      const st = await this.engine.apoStatus(physicalId)
      return {
        ready: st.registered && st.audioDgOk,
        applied: st.installed && !st.needsRepair && same(st.configPath, this.store.apoDir),
        needsRepair: st.needsRepair
      }
    } catch {
      return { ready: false, applied: false, needsRepair: false }
    }
  }

  /** (re)starts listening to the strip on its listen output; stops when no output is chosen */
  async listen(strip: Strip): Promise<AssignResult> {
    await this.release(strip.id)
    if (!strip.physicalId || !strip.listenId) return { ok: true }
    try {
      await this.engine.listen({ stripId: strip.id, sourceId: strip.physicalId, sourceIsCapture: strip.kind === 'input', targetId: strip.listenId })
      return { ok: true }
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    }
  }

  async release(stripId: string): Promise<void> {
    try {
      await this.engine.unlisten(stripId)
    } catch {
      /* not running */
    }
  }

  /** app start: make sure every saved strip is applied, then resume listening */
  async restoreAll(): Promise<void> {
    for (const s of this.strips) {
      if (!s.physicalId) continue
      const r = await this.assign(s)
      if (!r.ok) {
        this.emit('message', `"${s.name}": ${r.error}`)
        continue
      }
      const l = await this.listen(s)
      if (!l.ok) this.emit('message', `"${s.name}": ${l.error}`)
    }
  }

  async openPanel(options: PanelOptions): Promise<void> {
    // A plug-in window always listens to the strip's own device (the source). The Listen output is only
    // there for the user's ears: feeding it to the window would show the wrong signal, and with a loopback
    // source it could even build a feedback loop.
    const strip = this.strips.find((s) => s.id === options.stripId)
    await this.engine.openPanel({
      ...options,
      sourceId: strip && strip.physicalId ? strip.physicalId : options.sourceId,
      listenId: strip?.listenId ?? ''
    })
  }

  async closePanel(stripId: string, slotKey: string): Promise<void> {
    await this.engine.closePanel(stripId, slotKey)
  }

  private async restartListen(stripId: string): Promise<void> {
    const s = this.strips.find((x) => x.id === stripId)
    if (!s) return
    this.emit('message', `An audio device of "${s.name}" changed, reconnecting...`)
    await new Promise((r) => setTimeout(r, 1500))
    const r = await this.listen(s)
    this.emit('message', r.ok ? `"${s.name}" reconnected.` : `"${s.name}": ${r.error}`)
  }

  dispose(): void {
    this.engine.dispose()
  }
}
