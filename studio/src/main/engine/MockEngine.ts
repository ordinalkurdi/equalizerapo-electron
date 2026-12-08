import { EventEmitter } from 'node:events'
import type { PhysicalDevice } from '../../shared/types'
import type { ApoStatus, Engine, PoolEndpoint, StartOptions } from './Engine'

/** Fake devices and moving meters: for developing the UI without Windows / the driver */
export class MockEngine extends EventEmitter implements Engine {
  readonly kind = 'mock' as const
  private running = new Map<string, number>()
  private timer: NodeJS.Timeout
  private t = 0

  constructor() {
    super()
    this.timer = setInterval(() => {
      this.t += 0.05
      const levels: Record<string, number> = {}
      let i = 0
      for (const id of this.running.keys()) {
        const v = 0.45 + 0.35 * Math.sin(this.t * (2 + i)) * Math.sin(this.t * 0.7 + i) + 0.1 * Math.random()
        levels[id] = Math.max(0, Math.min(1, v))
        i++
      }
      this.emit('levels', levels)
    }, 50)
  }

  async devices(): Promise<PhysicalDevice[]> {
    return [
      { id: 'out-speakers', name: 'Speakers (Realtek Audio)', kind: 'output' },
      { id: 'out-headphones', name: 'Headphones (USB DAC)', kind: 'output' },
      { id: 'out-hdmi', name: 'LG ULTRAGEAR (NVIDIA High Definition Audio)', kind: 'output' },
      { id: 'in-mic', name: 'Microphone (Realtek Audio)', kind: 'input' },
      { id: 'in-headset', name: 'Headset Microphone (USB DAC)', kind: 'input' }
    ]
  }

  async pool(): Promise<PoolEndpoint[]> {
    return Array.from({ length: 8 }, (_, i) => ({ id: `mock-vad-${i + 1}`, name: `Equalizer APO Output ${i + 1}` }))
  }

  async start(o: StartOptions): Promise<{ renamed: boolean }> {
    this.running.set(o.stripId, 1)
    return { renamed: false }
  }

  async stop(stripId: string): Promise<void> {
    this.running.delete(stripId)
  }

  private apoDevices = new Map<string, string>() // endpointId -> config dir

  async apoStatus(endpointId: string): Promise<ApoStatus> {
    return { registered: true, audioDgOk: true, installed: this.apoDevices.has(endpointId), configPath: this.apoDevices.get(endpointId) ?? '' }
  }

  async apoInstall(endpointId: string, configDir: string): Promise<void> {
    this.apoDevices.set(endpointId, configDir)
  }

  async apoUninstall(endpointId: string): Promise<void> {
    this.apoDevices.delete(endpointId)
  }

  async openPanel(stripId: string, slot: number, library: string): Promise<void> {
    if (!library.trim()) throw new Error('No plug-in file selected.')
    // pretend the user tweaked a knob in the plug-in window
    setTimeout(() => this.emit('panel', stripId, slot, `ChunkData "mock-${Date.now() % 1000}"`), 1200)
  }

  async closePanel(stripId: string, slot: number): Promise<void> {
    this.emit('panelClosed', stripId, slot)
  }

  dispose(): void {
    clearInterval(this.timer)
  }
}
