import type { ReactElement } from 'react'
import { useEffect, useState } from 'react'
import type { Strip } from '../../../shared/types'
import { Fader } from './Fader'
import { Icon } from './Icons'
import { Knob } from './Knob'
import { Meter } from './Meter'
import { NumField } from './NumField'

interface Props {
  strip: Strip
  index: number
  selected: boolean
  onSelect: () => void
  onChange: (patch: Partial<Strip>) => void
  onRename: (name: string) => void
}

/** One mixer strip, laid out like an FL Studio mixer track */
export function FlStrip({ strip: s, index, selected, onSelect, onChange, onRename }: Props): ReactElement {
  const [renaming, setRenaming] = useState(false)
  const [name, setName] = useState(s.name)
  const [delayOpen, setDelayOpen] = useState(false)
  useEffect(() => setName(s.name), [s.name])
  useEffect(() => {
    if (!selected) setDelayOpen(false)
  }, [selected])
  const fxCount = s.slots.filter((x) => x.type !== null && x.enabled).length

  return (
    <div className={`fl-strip${selected ? ' selected' : ''}${s.enabled ? '' : ' bypassed'}`} onPointerDown={onSelect}>
      <div className="fl-num">{index + 1}</div>

      <div className="fl-meterbox" onDoubleClick={() => setRenaming(true)} title={`${s.name}\nDouble-click to rename`}>
        <div className="fl-name">{s.name}</div>
        <span className={`fl-kind ${s.kind === 'input' ? 'in' : 'out'}`}>{s.kind === 'input' ? 'IN' : 'OUT'}</span>
        <Meter id={s.id} />
      </div>
      {renaming && (
        <input
          className="fl-rename"
          autoFocus
          value={name}
          placeholder='Empty = "<device> (Changed)"'
          onChange={(e) => setName(e.target.value)}
          onFocus={(e) => e.target.select()}
          onBlur={() => {
            setRenaming(false)
            if (name !== s.name) onRename(name)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
            if (e.key === 'Escape') {
              setName(s.name)
              setRenaming(false)
            }
          }}
        />
      )}

      <button className={`fl-led${s.enabled ? ' on' : ''}`} title="Enable / bypass the effects of this strip" onClick={() => onChange({ enabled: !s.enabled })} />

      <Knob size={30} min={-1} max={1} bipolar def={0} value={s.pan} title={`Pan ${s.pan === 0 ? 'center' : (s.pan * 100).toFixed(0) + ' %'} (double-click = center)`} onChange={(pan) => onChange({ pan: Math.abs(pan) < 0.04 ? 0 : Math.round(pan * 100) / 100 })} />

      <button className={`fl-mini${s.swap ? ' on' : ''}`} title="Swap left / right" onClick={() => onChange({ swap: !s.swap })}>
        <Icon name="swap" size={12} />
      </button>
      <button className={`fl-mini${s.invert ? ' on' : ''}`} title="Invert phase" onClick={() => onChange({ invert: !s.invert })}>
        <Icon name="phase" size={12} />
      </button>

      <div className="fl-faderzone">
        <button className={`fl-mute${s.muted ? ' on' : ''}`} title="Mute" onClick={() => onChange({ muted: !s.muted })} />
        <Fader value={s.volumeDb} onChange={(volumeDb) => onChange({ volumeDb })} title={`${s.volumeDb.toFixed(1)} dB (double-click = 0 dB)`} />
      </div>

      <div className="fl-volume">
        <span>{Math.round(10 ** (s.volumeDb / 20) * 100)}%</span>
        <span>{s.volumeDb > 0 ? '+' : ''}{s.volumeDb.toFixed(1)} dB</span>
        <button title="Reset volume to 100 % (0 dB)" disabled={s.volumeDb === 0} onClick={() => onChange({ volumeDb: 0 })}>
          ↺
        </button>
      </div>

      <div className="fl-icons">
        <button className={`fl-icon${s.mono ? ' on' : ''}`} title="Mono" onClick={() => onChange({ mono: !s.mono })}>
          <Icon name="mono" size={13} />
        </button>
        <button className={`fl-icon${s.delayMs > 0 && s.delayOn ? ' on' : ''}`} title={`Delay ${s.delayMs} ms (click = set, right-click = on/off)`}
          onClick={() => setDelayOpen(!delayOpen)} onContextMenu={(e) => { e.preventDefault(); onChange({ delayOn: !s.delayOn }) }}>
          <Icon name="clock" size={13} />
        </button>
        <span className={`fl-dot${fxCount > 0 ? ' on' : ''}`} title={`${fxCount} effect(s) active`} />
      </div>
      {delayOpen && (
        <div className="fl-delay" onPointerDown={(e) => e.stopPropagation()}>
          <span>Delay</span>
          <NumField value={s.delayMs} min={0} max={5000} digits={2} onChange={(delayMs) => onChange({ delayMs, delayOn: true })} />
          <span>ms</span>
        </div>
      )}

      <button className="fl-arrow" onClick={onSelect}>
        {selected ? '▼' : '▲'}
      </button>
    </div>
  )
}
