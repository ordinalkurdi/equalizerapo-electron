import type { ReactElement } from 'react'
import { useEffect, useState } from 'react'
import type { Strip } from '../../../shared/types'
import { Fader } from './Fader'
import { Meter } from './Meter'
import { useT } from '../i18n'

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
  const { t } = useT()
  const [renaming, setRenaming] = useState(false)
  const [name, setName] = useState(s.name)
  useEffect(() => setName(s.name), [s.name])
  const fxCount = s.slots.filter((x) => x.type !== null && x.enabled).length

  return (
    <div className={`fl-strip${selected ? ' selected' : ''}${s.enabled ? '' : ' bypassed'}`} onPointerDown={onSelect}>
      <div className="fl-num">{index + 1}</div>

      <div className="fl-meterbox" onDoubleClick={() => setRenaming(true)} title={t('strip.renameTitle', { name: s.name })}>
        <div className="fl-name">{s.name}</div>
        <span className={`fl-kind ${s.kind === 'input' ? 'in' : 'out'}`}>{t(s.kind === 'input' ? 'strip.kindIn' : 'strip.kindOut')}</span>
        <Meter id={s.id} />
      </div>
      {renaming && (
        <input
          className="fl-rename"
          autoFocus
          value={name}
          placeholder={t('strip.renamePlaceholder')}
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

      <button className={`fl-led${s.enabled ? ' on' : ''}`} title={t('strip.bypassTitle')} onClick={() => onChange({ enabled: !s.enabled })} />

      <div className="fl-faderzone">
        <button className={`fl-mute${s.muted ? ' on' : ''}`} title={t('strip.muteTitle')} onClick={() => onChange({ muted: !s.muted })} />
        <Fader value={s.volumeDb} onChange={(volumeDb) => onChange({ volumeDb })} title={t('strip.faderTitle', { value: s.volumeDb.toFixed(1) })} />
      </div>

      <div className="fl-volume">
        <span>{s.volumeDb > 0 ? '+' : ''}{s.volumeDb.toFixed(1)} dB</span>
        <button title={t('strip.resetVolumeTitle')} disabled={s.volumeDb === 0} onClick={() => onChange({ volumeDb: 0 })}>
          ↺
        </button>
      </div>

      <div className="fl-icons">
        <span className={`fl-dot${fxCount > 0 ? ' on' : ''}`} title={t('strip.fxActiveTitle', { count: fxCount })} />
      </div>
      <button className="fl-arrow" onClick={onSelect}>
        {selected ? '▼' : '▲'}
      </button>
    </div>
  )
}
