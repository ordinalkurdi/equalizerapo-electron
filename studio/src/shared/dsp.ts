import type { Band, FilterType } from './types'
import { GRAPHIC_FREQS, filterHasGain } from './effects'

interface Coeffs {
  b0: number
  b1: number
  b2: number
  a0: number
  a1: number
  a2: number
}

/** RBJ audio-EQ-cookbook biquads */
export function biquad(type: FilterType, fc: number, gainDb: number, q: number, fs: number): Coeffs {
  const w0 = (2 * Math.PI * Math.min(fc, fs / 2 - 1)) / fs
  const cos = Math.cos(w0)
  const sin = Math.sin(w0)
  const Q = Math.max(q, 0.01)
  const alpha = sin / (2 * Q)
  const A = Math.pow(10, (filterHasGain(type) ? gainDb : 0) / 40)
  const sqA2alpha = 2 * Math.sqrt(A) * alpha

  switch (type) {
    case 'PK':
      return { b0: 1 + alpha * A, b1: -2 * cos, b2: 1 - alpha * A, a0: 1 + alpha / A, a1: -2 * cos, a2: 1 - alpha / A }
    case 'LS':
    case 'LSC':
      return {
        b0: A * (A + 1 - (A - 1) * cos + sqA2alpha),
        b1: 2 * A * (A - 1 - (A + 1) * cos),
        b2: A * (A + 1 - (A - 1) * cos - sqA2alpha),
        a0: A + 1 + (A - 1) * cos + sqA2alpha,
        a1: -2 * (A - 1 + (A + 1) * cos),
        a2: A + 1 + (A - 1) * cos - sqA2alpha
      }
    case 'HS':
    case 'HSC':
      return {
        b0: A * (A + 1 + (A - 1) * cos + sqA2alpha),
        b1: -2 * A * (A - 1 + (A + 1) * cos),
        b2: A * (A + 1 + (A - 1) * cos - sqA2alpha),
        a0: A + 1 - (A - 1) * cos + sqA2alpha,
        a1: 2 * (A - 1 - (A + 1) * cos),
        a2: A + 1 - (A - 1) * cos - sqA2alpha
      }
    case 'LP':
      return { b0: (1 - cos) / 2, b1: 1 - cos, b2: (1 - cos) / 2, a0: 1 + alpha, a1: -2 * cos, a2: 1 - alpha }
    case 'HP':
      return { b0: (1 + cos) / 2, b1: -(1 + cos), b2: (1 + cos) / 2, a0: 1 + alpha, a1: -2 * cos, a2: 1 - alpha }
    case 'BP':
      return { b0: alpha, b1: 0, b2: -alpha, a0: 1 + alpha, a1: -2 * cos, a2: 1 - alpha }
    case 'NO':
      return { b0: 1, b1: -2 * cos, b2: 1, a0: 1 + alpha, a1: -2 * cos, a2: 1 - alpha }
    case 'AP':
      return { b0: 1 - alpha, b1: -2 * cos, b2: 1 + alpha, a0: 1 + alpha, a1: -2 * cos, a2: 1 - alpha }
  }
}

/** |H| in dB at frequency f */
export function magnitudeDb(c: Coeffs, f: number, fs: number): number {
  const w = (2 * Math.PI * f) / fs
  const cw = Math.cos(w)
  const c2w = Math.cos(2 * w)
  const num = c.b0 ** 2 + c.b1 ** 2 + c.b2 ** 2 + 2 * (c.b0 * c.b1 + c.b1 * c.b2) * cw + 2 * c.b0 * c.b2 * c2w
  const den = c.a0 ** 2 + c.a1 ** 2 + c.a2 ** 2 + 2 * (c.a0 * c.a1 + c.a1 * c.a2) * cw + 2 * c.a0 * c.a2 * c2w
  return 10 * Math.log10(Math.max(num, 1e-30) / Math.max(den, 1e-30))
}

export const logSpace = (from: number, to: number, n: number): number[] =>
  Array.from({ length: n }, (_, i) => from * Math.pow(to / from, i / (n - 1)))

/** Summed response of all active bands, in dB */
export function peqResponse(bands: Band[], freqs: number[], fs = 48000): number[] {
  const active = bands.filter((b) => b.on).map((b) => biquad(b.type, b.freq, b.gain, b.q, fs))
  return freqs.map((f) => active.reduce((sum, c) => sum + magnitudeDb(c, f, fs), 0))
}

/** Graphic EQ response: linear interpolation between the band gains on a log-frequency axis */
export function graphicResponse(gains: number[], freqs: number[]): number[] {
  return freqs.map((f) => {
    if (f <= GRAPHIC_FREQS[0]) return gains[0] ?? 0
    for (let i = 1; i < GRAPHIC_FREQS.length; i++) {
      if (f <= GRAPHIC_FREQS[i]) {
        const t = Math.log(f / GRAPHIC_FREQS[i - 1]) / Math.log(GRAPHIC_FREQS[i] / GRAPHIC_FREQS[i - 1])
        return (gains[i - 1] ?? 0) * (1 - t) + (gains[i] ?? 0) * t
      }
    }
    return gains[GRAPHIC_FREQS.length - 1] ?? 0
  })
}
