import type { ReactElement } from 'react'
import { useMemo } from 'react'
import type { ChannelEq, EqBand } from '../../../shared/types'
import { biquad, logSpace, magnitudeDb } from '../../../shared/dsp'
import { Fader } from './Fader'
import { Knob } from './Knob'
import { useT } from '../i18n'

const W = 150
const H = 94
const FREQS = logSpace(20, 20000, 90)
const xOf = (f: number): number => 4 + (Math.log(f / 20) / Math.log(1000)) * (W - 8)
const yOf = (db: number): number => H / 2 - (Math.max(-18, Math.min(18, db)) / 18) * (H / 2 - 4)

const BANDS: { key: keyof ChannelEq; type: 'LS' | 'PK' | 'HS' }[] = [
  { key: 'low', type: 'LS' },
  { key: 'mid', type: 'PK' },
  { key: 'high', type: 'HS' }
]

/** The "Equalizer" block of every strip: response graph, 3 gain faders, frequency and Q knobs */
export function EqSection({ eq, onChange }: { eq: ChannelEq; onChange: (eq: ChannelEq) => void }): ReactElement {
  const { t } = useT()
  const curve = useMemo(() => {
    const coeffs = BANDS.map((b) => biquad(b.type, eq[b.key].freq, eq[b.key].gain, eq[b.key].q, 48000))
    return FREQS.map((f) => coeffs.reduce((s, c) => s + magnitudeDb(c, f, 48000), 0))
  }, [eq])
  const path = curve.map((v, i) => `${i ? 'L' : 'M'}${xOf(FREQS[i]).toFixed(1)},${yOf(v).toFixed(1)}`).join(' ')
  const set = (key: keyof ChannelEq, patch: Partial<EqBand>): void => onChange({ ...eq, [key]: { ...eq[key], ...patch } })

  return (
    <div className="eq">
      <div className="eq-top">
        <svg className="eq-graph" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
          {[-12, -6, 6, 12].map((d) => (
            <line key={d} x1="0" x2={W} y1={yOf(d)} y2={yOf(d)} className="eq-grid" />
          ))}
          {[100, 1000, 10000].map((f) => (
            <line key={f} y1="0" y2={H} x1={xOf(f)} x2={xOf(f)} className="eq-grid" />
          ))}
          <path d={path} className="eq-curve" />
        </svg>
        <div className="eq-faders">
          {BANDS.map((b) => (
            <Fader key={b.key} small min={-18} max={18} value={eq[b.key].gain} onChange={(gain) => set(b.key, { gain: Math.round(gain * 2) / 2 })} title={t('eq.gainTitle', { band: t(`eq.${b.key}`) })} />
          ))}
        </div>
      </div>
      <div className="eq-bottom">
        <div className="eq-label">{t('eq.title')}</div>
        <div className="eq-knobs">
          <div className="eq-knobrow" title={t('eq.frequency')}>
            <span className="eq-sym">ω</span>
            {BANDS.map((b) => (
              <Knob key={b.key} size={18} min={Math.log10(20)} max={Math.log10(20000)} value={Math.log10(eq[b.key].freq)} def={Math.log10({ low: 120, mid: 1000, high: 8000 }[b.key])}
                title={t('eq.freqTitle', { band: t(`eq.${b.key}`), freq: Math.round(eq[b.key].freq) })} onChange={(v) => set(b.key, { freq: Math.round(10 ** v) })} />
            ))}
          </div>
          <div className="eq-knobrow" title={t('eq.bandwidth')}>
            <span className="eq-sym">↔</span>
            {BANDS.map((b) => (
              <Knob key={b.key} size={18} min={Math.log10(0.2)} max={Math.log10(10)} value={Math.log10(eq[b.key].q)} def={Math.log10(b.key === 'mid' ? 1 : 0.7)}
                title={t('eq.qTitle', { band: t(`eq.${b.key}`), q: eq[b.key].q })} onChange={(v) => set(b.key, { q: Math.round(10 ** v * 100) / 100 })} />
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
