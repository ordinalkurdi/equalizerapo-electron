import { describe, expect, it } from 'vitest'
import { stripToConfig, slotLines, channelMatrix } from '../src/shared/configWriter'
import { biquad, magnitudeDb, peqResponse, graphicResponse, logSpace } from '../src/shared/dsp'
import { EFFECTS, GRAPHIC_FREQS, newBand, newStrip } from '../src/shared/effects'

describe('configWriter', () => {
  it('writes preamp, filters and a disabled slot as comments', () => {
    const s = newStrip(0, 'a')
    s.name = 'Speakers (Changed)'
    s.volumeDb = -3
    s.slots[0] = { type: 'peq', enabled: true, bands: [newBand({ freq: 80, gain: 3.5, q: 0.9 }), newBand({ type: 'LP', freq: 9000, q: 0.7 })] }
    s.slots[1] = { type: 'delay', enabled: false, value: 10, unit: 'ms' }
    s.slots[2] = { type: 'vst', enabled: true, library: 'C:\\VST3\\Comp.vst3', extra: '' }
    const text = stripToConfig(s)
    expect(text).toContain('Preamp: -3 dB')
    expect(text).toContain('Filter: ON PK Fc 80 Hz Gain 3.5 dB Q 0.9')
    expect(text).toContain('Filter: ON LP Fc 9000 Hz Q 0.7') // no gain for a low pass
    expect(text).toContain('# Delay: 10 ms')
    expect(text).toContain('VSTPlugin: Library "C:\\VST3\\Comp.vst3"')
  })
  it('bypass and mute', () => {
    const s = newStrip(0, 'a')
    s.muted = true
    expect(stripToConfig(s)).toContain('Preamp: -120 dB')
    s.enabled = false
    expect(stripToConfig(s)).not.toContain('Preamp')
  })
  it('skips flat graphic EQ and empty fields', () => {
    expect(slotLines({ type: 'graphic', enabled: true, gains: GRAPHIC_FREQS.map(() => 0) })).toEqual([])
    expect(slotLines({ type: 'convolution', enabled: true, file: '  ' })).toEqual([])
    const g = GRAPHIC_FREQS.map(() => 0)
    g[3] = 2.5
    expect(slotLines({ type: 'graphic', enabled: true, gains: g })[0]).toMatch(/^GraphicEQ: 20 0; 25 0; 31\.5 0; 40 2\.5; /)
  })
  it('every effect creates a slot that writes valid lines', () => {
    for (const e of EFFECTS) expect(Array.isArray(slotLines(e.create()))).toBe(true)
  })
})

describe('dsp', () => {
  it('a peak filter has its gain at the centre frequency', () => {
    const c = biquad('PK', 1000, 6, 1, 48000)
    expect(magnitudeDb(c, 1000, 48000)).toBeCloseTo(6, 1)
    expect(magnitudeDb(c, 20, 48000)).toBeCloseTo(0, 0)
  })
  it('a low pass is -3 dB at the corner and falls above', () => {
    const c = biquad('LP', 1000, 0, Math.SQRT1_2, 48000)
    expect(magnitudeDb(c, 1000, 48000)).toBeCloseTo(-3, 0)
    expect(magnitudeDb(c, 8000, 48000)).toBeLessThan(-30)
  })
  it('shelves reach their gain far from the corner', () => {
    expect(magnitudeDb(biquad('LS', 200, 5, 0.7, 48000), 20, 48000)).toBeCloseTo(5, 0)
    expect(magnitudeDb(biquad('HS', 4000, -4, 0.7, 48000), 18000, 48000)).toBeCloseTo(-4, 0)
  })
  it('sums bands and interpolates the graphic EQ', () => {
    const f = logSpace(20, 20000, 5)
    expect(peqResponse([], f)).toEqual(f.map(() => 0))
    const g = GRAPHIC_FREQS.map(() => 0)
    g[17] = 6 // 1 kHz
    expect(graphicResponse(g, [1000])[0]).toBeCloseTo(6)
    expect(graphicResponse(g, [20])[0]).toBeCloseTo(0)
  })
})

describe('channel controls', () => {
  it('identity writes nothing, swap / invert / mono / pan write one Copy line', () => {
    const s = newStrip(0, 'a')
    expect(channelMatrix(s)).toBeNull()
    expect(stripToConfig(s)).not.toContain('Copy:')
    s.swap = true
    expect(stripToConfig(s)).toContain('Copy: L=1*R R=1*L')
    s.swap = false
    s.invert = true
    expect(stripToConfig(s)).toContain('Copy: L=-1*L R=-1*R')
    s.invert = false
    s.mono = true
    expect(stripToConfig(s)).toContain('Copy: L=0.5*L+0.5*R R=0.5*L+0.5*R')
    s.mono = false
    s.pan = 0.5
    expect(stripToConfig(s)).toContain('Copy: L=0.5*L R=1*R')
    s.pan = -0.25
    expect(stripToConfig(s)).toContain('Copy: L=1*L R=0.75*R')
  })
  it('delay and the 3 band equalizer', () => {
    const s = newStrip(0, 'a')
    s.delayMs = 12.5
    s.eq.low.gain = 4
    s.eq.high = { gain: -3, freq: 9000, q: 0.7 }
    let t = stripToConfig(s)
    expect(t).toContain('Delay: 12.5 ms')
    expect(t).toContain('Filter: ON LS Fc 120 Hz Gain 4 dB Q 0.7')
    expect(t).toContain('Filter: ON HS Fc 9000 Hz Gain -3 dB Q 0.7')
    expect(t).not.toContain('ON PK') // flat mid band writes nothing
    s.delayOn = false
    t = stripToConfig(s)
    expect(t).not.toContain('Delay:')
  })
})
