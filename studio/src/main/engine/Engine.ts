import type { EventEmitter } from 'node:events'
import type { PhysicalDevice } from '../../shared/types'

export interface ApoStatus {
  registered: boolean
  audioDgOk: boolean
  installed: boolean
  needsRepair: boolean
  configPath: string
}

export interface ListenOptions {
  stripId: string
  /** the device whose (APO processed) signal is played */
  sourceId: string
  /** true: a microphone; false: loopback of a playback device */
  sourceIsCapture: boolean
  /** the output device to listen on; with `asio` the name of the ASIO driver */
  targetId: string
  /** play directly on an ASIO driver (bypasses the Windows mixer) instead of a WASAPI output */
  asio?: boolean
}

export interface PanelOptions {
  stripId: string
  slotKey: string
  library: string
  extra: string
  /** native handle (decimal) of the Studio window that owns the plug-in window, so that it stays in front of it */
  owner: string
  sourceId: string
  sourceIsCapture: boolean
  /** the strip's Listen output ('' = not listening); the panel must never be fed from it */
  listenId?: string
}

/**
 * The native side (eapo-engine.exe). Events:
 *   'levels' (Record<stripId, 0..1>)  peak levels of the strips that are being listened to, ~20 Hz
 *   'lost'   (stripId)                a device of that listen stream was removed / changed
 *   'crashed'                         the engine process died
 *   'panel'  (stripId, slotKey, extra)  the plug-in changed a parameter in its own window
 *   'panelClosed' (stripId, slotKey)    the plug-in window was closed
 */
export interface Engine extends EventEmitter {
  readonly kind: 'native' | 'mock'
  /** playback and recording devices */
  devices(): Promise<PhysicalDevice[]>
  /** is the Equalizer APO installed on this device? */
  apoStatus(endpointId: string): Promise<ApoStatus>
  /** installs the APO on the device (administrator prompt), config folder = configDir */
  apoInstall(endpointId: string, configDir: string): Promise<void>
  apoUninstall(endpointId: string): Promise<void>
  /** names of the installed ASIO drivers */
  asioDrivers(): Promise<string[]>
  listen(options: ListenOptions): Promise<void>
  /** live volume of a listen stream in dB (-60 or less = mute) */
  setListenVolume(stripId: string, db: number): Promise<void>
  unlisten(stripId: string): Promise<void>
  /** opens the window of a VST plug-in in the engine process; resolves when it is open */
  openPanel(options: PanelOptions): Promise<void>
  closePanel(stripId: string, slotKey: string): Promise<void>
  dispose(): void
}
