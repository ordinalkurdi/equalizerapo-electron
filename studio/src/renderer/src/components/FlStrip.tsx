import type { ReactElement } from 'react'
import { useEffect, useState } from 'react'
import type { Strip } from '../../../shared/types'
import { Fader } from './Fader'
import { Meter } from './Meter'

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
  useEffect(() => setName(s.name), [s.name])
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

      <div className="fl-faderzone">
        <button className={`fl-mute${s.muted ? ' on' : ''}`} title="Mute" onClick={() => onChange({ muted: !s.muted })} />
        <Fader value={s.volumeDb} onChange={(volumeDb) => onChange({ volumeDb })} title={`${s.volumeDb.toFixed(1)} dB (double-click = 0 dB)`} />
      </div>

      <div className="fl-volume">
        <span>{s.volumeDb > 0 ? '+' : ''}{s.volumeDb.toFixed(1)} dB</span>
        <button title="Reset volume to 0 dB" disabled={s.volumeDb === 0} onClick={() => onChange({ volumeDb: 0 })}>
          ↺
        </button>
      </div>

      <div className="fl-icons">
        <span className={`fl-dot${fxCount > 0 ? ' on' : ''}`} title={`${fxCount} effect(s) active`} />
      </div>
      <button className="fl-arrow" onClick={onSelect}>
        {selected ? '▼' : '▲'}
      </button>
    </div>
  )
}
