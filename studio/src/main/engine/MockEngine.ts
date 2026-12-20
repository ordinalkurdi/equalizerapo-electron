import { EventEmitter } from 'node:events'
import type { PhysicalDevice } from '../../shared/types'
import type { ApoStatus, Engine, ListenOptions, PanelOptions } from './Engine'

/** Fake devices and moving meters: for developing the UI without Windows */
export class MockEngine extends EventEmitter implements Engine {
  readonly kind = 'mock' as const
  private listening = new Set<string>()
  private apoDevices = new Map<string, string>() // endpointId -> config dir
  private timer: NodeJS.Timeout
  private t = 0

  constructor() {
    super()
    this.timer = setInterval(() => {
      this.t += 0.05
      const levels: Record<string, number> = {}
      let i = 0
      for (const id of this.listening) {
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

  async apoStatus(endpointId: string): Promise<ApoStatus> {
    return {
      registered: true,
      audioDgOk: true,
      installed: this.apoDevices.has(endpointId),
      needsRepair: false,
      configPath: this.apoDevices.get(endpointId) ?? ''
    }
  }

  async apoInstall(endpointId: string, configDir: string): Promise<void> {
    this.apoDevices.set(endpointId, configDir)
  }

  async apoUninstall(endpointId: string): Promise<void> {
    this.apoDevices.delete(endpointId)
  }

  async setListenVolume(): Promise<void> {
    /* nothing to hear in the mock */
  }

  async asioDrivers(): Promise<string[]> {
    return ['FL Studio ASIO', 'ASIO4ALL v2', 'Focusrite USB ASIO']
  }

  async listen(o: ListenOptions): Promise<void> {
    if (!o.asio && !o.sourceIsCapture && o.sourceId === o.targetId) throw new Error('Choose a different output than the device itself (that would feed back).')
    this.listening.add(o.stripId)
  }

  async unlisten(stripId: string): Promise<void> {
    this.listening.delete(stripId)
  }

  async openPanel(o: PanelOptions): Promise<void> {
    if (!o.library.trim()) throw new Error('No plug-in file selected.')
    // pretend the user tweaked a knob in the plug-in window
    setTimeout(() => this.emit('panel', o.stripId, o.slotKey, `ChunkData "mock-${Date.now() % 1000}"`), 1200)
  }

  async closePanel(stripId: string, slotKey: string): Promise<void> {
    this.emit('panelClosed', stripId, slotKey)
  }

  dispose(): void {
    clearInterval(this.timer)
  }
}
