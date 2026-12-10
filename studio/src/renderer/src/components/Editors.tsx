import type { ReactElement } from 'react'
import { useState } from 'react'
import type { Band, FilterType, Slot } from '../../../shared/types'
import { FILTER_TYPES, GRAPHIC_FREQS, filterHasGain, newBand } from '../../../shared/effects'
import { GraphicGraph, PeqGraph } from './EqGraph'
import { NumField } from './NumField'

type Patch<T extends Slot> = (p: Partial<T>) => void
type Of<K extends NonNullable<Slot['type']>> = Extract<Slot, { type: K }>

export function PreampEditor({ slot, set }: { slot: Of<'preamp'>; set: Patch<Of<'preamp'>> }): ReactElement {
  return (
    <div className="editor row">
      <label>Gain</label>
      <input type="range" min={-30} max={30} step={0.5} value={slot.gain} onChange={(e) => set({ gain: +e.target.value })} />
      <NumField value={slot.gain} min={-60} max={60} onChange={(gain) => set({ gain })} />
      <span className="unit">dB</span>
    </div>
  )
}

export function PeqEditor({ slot, set }: { slot: Of<'peq'>; set: Patch<Of<'peq'>> }): ReactElement {
  const [sel, setSel] = useState(0)
  const change = (i: number, patch: Partial<Band>): void => set({ bands: slot.bands.map((b, k) => (k === i ? { ...b, ...patch } : b)) })
  return (
    <div className="editor">
      <PeqGraph bands={slot.bands} selected={sel} onSelect={setSel} onChange={change} />
      <table className="bands">
        <thead>
          <tr>
            <th />
            <th>Type</th>
            <th>Freq</th>
            <th>Gain</th>
            <th>Q</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {slot.bands.map((b, i) => (
            <tr key={i} className={i === sel ? 'sel' : ''} onPointerDown={() => setSel(i)}>
              <td>
                <input type="checkbox" checked={b.on} onChange={(e) => change(i, { on: e.target.checked })} />
              </td>
              <td>
                <select value={b.type} onChange={(e) => change(i, { type: e.target.value as FilterType })}>
                  {FILTER_TYPES.map((t) => (
                    <option key={t.type} value={t.type} title={t.label}>
                      {t.type}
                    </option>
                  ))}
                </select>
              </td>
              <td>
                <NumField value={b.freq} min={10} max={24000} digits={0} onChange={(freq) => change(i, { freq })} />
              </td>
              <td>
                <NumField value={b.gain} min={-30} max={30} disabled={!filterHasGain(b.type)} onChange={(gain) => change(i, { gain })} />
              </td>
              <td>
                <NumField value={b.q} min={0.05} max={50} digits={2} onChange={(q) => change(i, { q })} />
              </td>
              <td>
                <button className="icon" title="Remove band" onClick={() => set({ bands: slot.bands.filter((_, k) => k !== i) })}>
                  ×
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button className="btn small" disabled={slot.bands.length >= 24} onClick={() => set({ bands: [...slot.bands, newBand()] })}>
        + Add band
      </button>
    </div>
  )
}

export function GraphicEditor({ slot, set }: { slot: Of<'graphic'>; set: Patch<Of<'graphic'>> }): ReactElement {
  return (
    <div className="editor">
      <GraphicGraph freqs={GRAPHIC_FREQS} gains={slot.gains} onChange={(gains) => set({ gains })} />
      <button className="btn small" onClick={() => set({ gains: GRAPHIC_FREQS.map(() => 0) })}>
        Reset
      </button>
    </div>
  )
}

function NoiseSlider({ label, value, max, step, onChange }: { label: string; value: number; max: number; step: number; onChange: (v: number) => void }): ReactElement {
  const change = (text: string): void => onChange(Math.min(max, Math.max(0, Number(text) || 0)))
  return (
    <div style={{ marginBottom: 8 }}>
      <div style={{ marginBottom: 4 }}>{label}</div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <input type="number" min={0} max={max} step={step} value={value} onChange={(e) => change(e.target.value)} style={{ width: 64 }} />
        <input type="range" min={0} max={max} step={step} value={value} onChange={(e) => change(e.target.value)} style={{ flex: 1, minWidth: 0 }} />
      </div>
    </div>
  )
}

export function NoiseEditor({ slot, set }: { slot: Of<'rnnoise'>; set: Patch<Of<'rnnoise'>> }): ReactElement {
  return (
    <div className="editor">
      <NoiseSlider label="Voice threshold (%)" value={slot.threshold} max={99} step={1} onChange={(threshold) => set({ threshold })} />
      <NoiseSlider label="Hold after speech (ms)" value={slot.graceMs} max={2000} step={10} onChange={(graceMs) => set({ graceMs })} />
    </div>
  )
}

export function DelayEditor({ slot, set }: { slot: Of<'delay'>; set: Patch<Of<'delay'>> }): ReactElement {
  return (
    <div className="editor row">
      <label>Delay</label>
      <NumField value={slot.value} min={0} max={100000} digits={3} onChange={(value) => set({ value })} />
      <select value={slot.unit} onChange={(e) => set({ unit: e.target.value as 'ms' | 'samples' })}>
        <option value="ms">ms</option>
        <option value="samples">samples</option>
      </select>
    </div>
  )
}

export function FileEditor(props: {
  label: string
  value: string
  placeholder: string
  kind: 'ir' | 'vst'
  onChange: (v: string) => void
  extra?: { label: string; value: string; placeholder: string; onChange: (v: string) => void }
}): ReactElement {
  return (
    <div className="editor">
      <div className="row">
        <label>{props.label}</label>
        <input className="grow" value={props.value} placeholder={props.placeholder} onChange={(e) => props.onChange(e.target.value)} />
        <button
          className="btn small"
          onClick={async () => {
            const f = await window.studio.pickFile(props.kind)
            if (f) props.onChange(f)
          }}
        >
          Browse...
        </button>
      </div>
      {props.extra && (
        <div className="row">
          <label>{props.extra.label}</label>
          <input className="grow" value={props.extra.value} placeholder={props.extra.placeholder} onChange={(e) => props.extra!.onChange(e.target.value)} />
        </div>
      )}
    </div>
  )
}

export function TextEditor(props: { label: string; value: string; placeholder: string; multiline?: boolean; onChange: (v: string) => void }): ReactElement {
  return (
    <div className="editor row">
      <label>{props.label}</label>
      {props.multiline ? (
        <textarea className="grow" rows={3} value={props.value} placeholder={props.placeholder} onChange={(e) => props.onChange(e.target.value)} />
      ) : (
        <input className="grow" value={props.value} placeholder={props.placeholder} onChange={(e) => props.onChange(e.target.value)} />
      )}
    </div>
  )
}
