import { ChildProcessWithoutNullStreams, spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { createInterface } from 'node:readline'
import type { PhysicalDevice } from '../../shared/types'
import type { ApoStatus, Engine, PoolEndpoint, StartOptions } from './Engine'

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

  constructor(exePath: string) {
    super()
    this.proc = spawn(exePath, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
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
    else if (msg.event === 'panel') this.emit('panel', String(msg.stripId), Number(msg.slot), String(msg.extra ?? ''))
    else if (msg.event === 'panelClosed') this.emit('panelClosed', String(msg.stripId), Number(msg.slot))
  }

  private request(cmd: string, ...args: string[]): Promise<any> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++
      const clean = args.map((a) => String(a).replace(/[\t\r\n]/g, ' '))
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`engine did not answer "${cmd}"`))
      }, 20000)
      this.pending.set(id, { resolve, reject, timer })
      this.proc.stdin.write([String(id), cmd, ...clean].join('\t') + '\n')
    })
  }

  async devices(): Promise<PhysicalDevice[]> {
    return (await this.request('devices')).devices as PhysicalDevice[]
  }

  async pool(): Promise<PoolEndpoint[]> {
    return (await this.request('pool')).pool as PoolEndpoint[]
  }

  async start(o: StartOptions): Promise<{ renamed: boolean }> {
    const r = await this.request('start', o.stripId, o.virtualId, o.physicalId, o.configPath, o.physicalName, o.virtualName, String(o.latencyMs))
    return { renamed: !!r.renamed }
  }

  async stop(stripId: string): Promise<void> {
    await this.request('stop', stripId)
  }

  async apoStatus(endpointId: string): Promise<ApoStatus> {
    const r = await this.request('apostatus', endpointId)
    return { registered: !!r.registered, audioDgOk: !!r.audioDgOk, installed: !!r.installed, configPath: String(r.configPath ?? '') }
  }

  async apoInstall(endpointId: string, configDir: string): Promise<void> {
    await this.request('apoinstall', endpointId, configDir)
  }

  async apoUninstall(endpointId: string): Promise<void> {
    await this.request('apouninstall', endpointId)
  }

  async openPanel(stripId: string, slot: number, library: string, extra: string): Promise<void> {
    await this.request('panel', stripId, String(slot), library, extra)
  }

  async closePanel(stripId: string, slot: number): Promise<void> {
    await this.request('closepanel', stripId, String(slot))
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
