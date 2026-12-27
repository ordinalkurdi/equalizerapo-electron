import type { Language } from './i18n'

export type Kind = 'output' | 'input'
export const SLOT_COUNT = 10

export type FilterType = 'PK' | 'LP' | 'HP' | 'BP' | 'LS' | 'HS' | 'NO' | 'AP' | 'LSC' | 'HSC'

export interface Band {
  on: boolean
  type: FilterType
  freq: number // Hz
  gain: number // dB (ignored by LP/HP/BP/NO/AP)
  q: number
}

/** One of the three bands of the compact channel equalizer (EqSection): no filter type, it is fixed */
export interface EqBand {
  freq: number // Hz
  gain: number // dB
  q: number
}

/** The three-band "Equalizer" block of a strip (low shelf / peak / high shelf) */
export interface ChannelEq {
  low: EqBand
  mid: EqBand
  high: EqBand
}

export type EffectType = 'preamp' | 'peq' | 'graphic' | 'delay' | 'convolution' | 'vst' | 'copy' | 'custom' | 'rnnoise'

/** `uid` identifies a slot independent of its position: slots can be swapped while a plug-in panel is open */
export type Slot = { enabled: boolean; uid: string } & (
  | { type: null }
  | { type: 'preamp'; gain: number }
  | { type: 'peq'; bands: Band[] }
  | { type: 'graphic'; gains: number[] } // GRAPHIC_FREQS.length values, dB
  | { type: 'delay'; value: number; unit: 'ms' | 'samples' }
  | { type: 'convolution'; file: string }
  | { type: 'vst'; library: string; extra: string }
  | { type: 'copy'; expr: string }
  | { type: 'rnnoise'; threshold: number; graceMs: number }
  | { type: 'custom'; line: string }
)

/** One strip = one real device (output or microphone) with its effect chain */
export interface Strip {
  id: string
  name: string // label of the strip
  customName: boolean // false: the label follows the device name
  kind: Kind
  physicalId: string // the real device the effects are applied to ('' = none chosen yet)
  physicalName: string
  listenId: string // output device to listen on ('' = off)
  listenName: string
  /** true: `listenId` is the name of an ASIO driver and the strip is played directly on it (missing = false: WASAPI output) */
  listenAsio?: boolean
  /** volume of the Listen output in dB (missing = 0); only the monitor, never the effects chain */
  listenVolumeDb?: number
  preset: string
  volumeDb: number
  muted: boolean
  enabled: boolean // bypass switch of the whole strip
  pan: number // -1 (left) .. +1 (right)
  swap: boolean // swap left / right
  invert: boolean // invert the phase
  mono: boolean // mix to mono
  delayMs: number
  delayOn: boolean
  slots: Slot[]
}

export interface PhysicalDevice {
  id: string
  name: string
  kind: Kind
}

export interface EngineStatus {
  engine: 'native' | 'mock'
  message: string // '' = fine
}

export interface AssignResult {
  ok: boolean
  error?: string
}

/** what the renderer sends to open a plug-in panel */
export interface PanelRequest {
  stripId: string
  slotKey: string // Slot.uid
  library: string
  extra: string
  /** the strip's device: its live audio is fed into the plug-in, so the panel's meters react */
  sourceId: string
  sourceIsCapture: boolean
}

import type { VstPlugin } from './plugins'

export interface AppState {
  strips: Strip[]
  selected: string // strip id or ''
  /** apply every strip to its device when the app starts (missing = true, for files from older versions) */
  autoApplyOnStart?: boolean
}

/** What the preload script exposes to the renderer as window.studio */
export interface StudioApi {
  deletePreset(name: string): Promise<void>
  getAutoStart(): Promise<boolean>
  setAutoStart(on: boolean): Promise<boolean>
  /** saves the UI language for main-process messages and the next start */
  setLanguage(language: Language): Promise<void>
  openDataFolder(): Promise<void>
  loadState(): Promise<AppState>
  saveState(state: AppState): Promise<void>
  devices(): Promise<PhysicalDevice[]>
  status(): Promise<EngineStatus>
  /** applies the strip to its device: installs the Equalizer APO there (administrator prompt on first use) */
  assign(strip: Strip): Promise<AssignResult>
  /** starts / stops listening to the strip on its listen output */
  listen(strip: Strip): Promise<AssignResult>
  /** names of the ASIO drivers installed on this PC (empty without Windows / ASIO) */
  asioDrivers(): Promise<string[]>
  /** changes the volume of a running Listen stream (dB) */
  listenVolume(stripId: string, db: number): Promise<void>
  release(stripId: string): Promise<void>
  presets(): Promise<string[]>
  savePreset(name: string, strip: Strip): Promise<boolean>
  loadPreset(name: string): Promise<Pick<Strip, 'slots' | 'volumeDb'> | null>
  pickFile(kind: 'ir' | 'vst'): Promise<string | null>
  /** installed VST plug-ins (scanned in the standard folders; cached, `rescan` scans again) */
  plugins(rescan?: boolean): Promise<VstPlugin[]>
  /** open the plug-in's own window (VST2 / VST3) next to the mouse cursor. Rejects with a readable error. */
  openPanel(request: PanelRequest): Promise<void>
  closePanel(stripId: string, slotKey: string): Promise<void>
  windowControl(action: 'minimize' | 'maximize' | 'close'): Promise<void>
  onLevels(cb: (levels: Record<string, number>) => void): () => void
  onStatus(cb: (status: EngineStatus) => void): () => void
  onMessage(cb: (text: string) => void): () => void
  /** a device was plugged in / removed: the list from devices() changed */
  onDevices(cb: (devices: PhysicalDevice[]) => void): () => void
  /** the plug-in changed a parameter in its panel: new options string for the slot (ChunkData ...) */
  onPanelState(cb: (stripId: string, slotKey: string, extra: string) => void): () => void
  onPanelClosed(cb: (stripId: string, slotKey: string) => void): () => void
}

declare global {
  interface Window {
    studio: StudioApi
  }
}
