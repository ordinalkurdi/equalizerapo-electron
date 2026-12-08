import type { EventEmitter } from 'node:events'
import type { Kind, PhysicalDevice } from '../../shared/types'

export interface PoolEndpoint {
  id: string
  name: string
}

export interface ApoStatus {
  registered: boolean
  audioDgOk: boolean
  installed: boolean
  configPath: string
}

export interface StartOptions {
  stripId: string
  kind: Kind
  physicalId: string
  physicalName: string
  virtualId: string // pool endpoint to record
  virtualName: string // wanted Windows name of the virtual device (best effort)
  configPath: string
  latencyMs: number
}

/**
 * The audio side. Events:
 *   'levels' (Record<stripId, 0..1>)  peak levels, ~20 Hz
 *   'lost'   (stripId)                a device of that strip was removed / changed
 *   'crashed'                         the engine process died
 *   'panel'  (stripId, slot, extra)   the plug-in changed a parameter in its own window
 *   'panelClosed' (stripId, slot)     the plug-in window was closed
 */
export interface Engine extends EventEmitter {
  readonly kind: 'native' | 'mock'
  devices(): Promise<PhysicalDevice[]>
  /** all virtual endpoints created by the EapoVad driver (assigned or not, also renamed ones) */
  pool(): Promise<PoolEndpoint[]>
  start(options: StartOptions): Promise<{ renamed: boolean }>
  stop(stripId: string): Promise<void>
  /** microphones: is the APO installed on this capture device? */
  apoStatus(endpointId: string): Promise<ApoStatus>
  /** installs the APO on the device (UAC prompt), config folder = configDir */
  apoInstall(endpointId: string, configDir: string): Promise<void>
  apoUninstall(endpointId: string): Promise<void>
  /** opens the window of a VST plug-in in the engine process; resolves when it is open */
  openPanel(stripId: string, slot: number, library: string, extra: string): Promise<void>
  closePanel(stripId: string, slot: number): Promise<void>
  dispose(): void
}
