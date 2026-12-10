import type { Band, EffectType, FilterType, Slot, Strip } from './types'
import { SLOT_COUNT } from './types'

/** 31 ISO third-octave centre frequencies */
export const GRAPHIC_FREQS = [
  20, 25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500,
  3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000
]

export const FILTER_TYPES: { type: FilterType; label: string; hasGain: boolean }[] = [
  { type: 'PK', label: 'Peak', hasGain: true },
  { type: 'LS', label: 'Low shelf', hasGain: true },
  { type: 'HS', label: 'High shelf', hasGain: true },
  { type: 'LSC', label: 'Low shelf (corner)', hasGain: true },
  { type: 'HSC', label: 'High shelf (corner)', hasGain: true },
  { type: 'LP', label: 'Low pass', hasGain: false },
  { type: 'HP', label: 'High pass', hasGain: false },
  { type: 'BP', label: 'Band pass', hasGain: false },
  { type: 'NO', label: 'Notch', hasGain: false },
  { type: 'AP', label: 'All pass', hasGain: false }
]

export const filterHasGain = (t: FilterType): boolean => FILTER_TYPES.find((f) => f.type === t)?.hasGain ?? false

export const newBand = (over: Partial<Band> = {}): Band => ({ on: true, type: 'PK', freq: 1000, gain: 0, q: 1, ...over })

export const newUid = (): string => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-3)

export interface EffectInfo {
  type: EffectType
  label: string
  create: () => Slot
}

export const EFFECTS: EffectInfo[] = [
  { type: 'preamp', label: 'Preamp', create: () => ({ type: 'preamp', enabled: true, uid: newUid(), gain: -3 }) },
  {
    type: 'peq',
    label: 'Parametric EQ',
    create: () => ({ type: 'peq', enabled: true, uid: newUid(), bands: [newBand({ freq: 100 }), newBand({ freq: 1000 }), newBand({ freq: 8000 })] })
  },
  { type: 'graphic', label: 'Graphic EQ (31 band)', create: () => ({ type: 'graphic', enabled: true, uid: newUid(), gains: GRAPHIC_FREQS.map(() => 0) }) },
  { type: 'rnnoise', label: 'Noise suppression', create: () => ({ type: 'rnnoise', enabled: true, uid: newUid(), threshold: 50, graceMs: 200 }) },
  { type: 'delay', label: 'Delay', create: () => ({ type: 'delay', enabled: true, uid: newUid(), value: 10, unit: 'ms' }) },
  { type: 'convolution', label: 'Convolution (IR file)', create: () => ({ type: 'convolution', enabled: true, uid: newUid(), file: '' }) },
  { type: 'vst', label: 'VST plugin', create: () => ({ type: 'vst', enabled: true, uid: newUid(), library: '', extra: '' }) },
  { type: 'copy', label: 'Channel mix', create: () => ({ type: 'copy', enabled: true, uid: newUid(), expr: 'L=0.5*L+0.5*R R=0.5*L+0.5*R' }) },
  { type: 'custom', label: 'Custom config line', create: () => ({ type: 'custom', enabled: true, uid: newUid(), line: '' }) }
]

export const effectLabel = (t: EffectType | null): string => EFFECTS.find((e) => e.type === t)?.label ?? '(empty)'

export const emptySlot = (): Slot => ({ type: null, enabled: true, uid: newUid() })

/** swaps two slots (a copy); the slots keep their uid, so open plug-in panels stay attached to their plug-in */
export function swapSlots(slots: Slot[], a: number, b: number): Slot[] {
  if (a === b || a < 0 || b < 0 || a >= slots.length || b >= slots.length) return slots
  const next = slots.slice()
  ;[next[a], next[b]] = [next[b], next[a]]
  return next
}

/** gives every slot a uid (files written by older versions have none; presets must not share uids with a strip) */
export const withUids = (slots: Slot[]): Slot[] => slots.map((s) => ({ ...s, uid: newUid() }) as Slot)

export function newStrip(index: number, id: string): Strip {
  return {
    id,
    name: `Insert ${index + 1}`,
    customName: false,
    kind: 'output',
    physicalId: '',
    physicalName: '',
    listenId: '',
    listenName: '',
    preset: '',
    volumeDb: 0,
    muted: false,
    enabled: true,
    pan: 0,
    swap: false,
    invert: false,
    mono: false,
    delayMs: 0,
    delayOn: true,
    slots: Array.from({ length: SLOT_COUNT }, emptySlot)
  }
}
