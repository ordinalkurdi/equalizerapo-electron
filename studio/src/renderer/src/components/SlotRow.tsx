import type { ReactElement } from 'react'
import { useState } from 'react'
import type { EffectType, Slot } from '../../../shared/types'
import { EFFECTS, effectLabel, emptySlot } from '../../../shared/effects'
import { slotLines } from '../../../shared/configWriter'
import { DelayEditor, FileEditor, GraphicEditor, PeqEditor, PreampEditor, TextEditor } from './Editors'
import { EffectMenu } from './EffectMenu'
import { Icon } from './Icons'

interface Props {
  index: number
  slot: Slot
  open: boolean
  panelOpen: boolean
  onToggleOpen: () => void
  onChange: (slot: Slot) => void
  onOpenPanel: () => void
  /** drag and drop: dropping a slot on another one swaps them */
  dragging: boolean
  dropTarget: boolean
  onDragStart: () => void
  onDragEnter: () => void
  onDrop: () => void
  onDragEnd: () => void
}

function summary(slot: Slot): string {
  switch (slot.type) {
    case null:
      return ''
    case 'peq':
      return `${slot.bands.filter((b) => b.on).length} bands`
    case 'graphic':
      return slot.gains.some((g) => g !== 0) ? 'custom curve' : 'flat'
    case 'vst':
      return slot.library.split(/[\\/]/).pop()?.replace(/\.(vst3|dll)$/i, '') ?? ''
    default:
      return slotLines(slot)[0]?.replace(/^[A-Za-z]+:\s*/, '') ?? ''
  }
}

export function SlotRow({ index, slot, open, panelOpen, onToggleOpen, onChange, onOpenPanel, dragging, dropTarget, onDragStart, onDragEnter, onDrop, onDragEnd }: Props): ReactElement {
  const [menu, setMenu] = useState(false)
  const empty = slot.type === null
  const isVst = slot.type === 'vst'
  const set = (p: Partial<Slot>): void => onChange({ ...slot, ...p } as Slot) // keeps the discriminated union intact

  const pick = (t: EffectType | null): void => {
    setMenu(false)
    if (t === slot.type) return
    onChange(t === null ? emptySlot() : { ...EFFECTS.find((x) => x.type === t)!.create(), enabled: true })
  }

  let editor: ReactElement | null = null
  if (open) {
    switch (slot.type) {
      case 'preamp':
        editor = <PreampEditor slot={slot} set={set} />
        break
      case 'peq':
        editor = <PeqEditor slot={slot} set={set} />
        break
      case 'graphic':
        editor = <GraphicEditor slot={slot} set={set} />
        break
      case 'delay':
        editor = <DelayEditor slot={slot} set={set} />
        break
      case 'convolution':
        editor = <FileEditor label="IR file" kind="ir" value={slot.file} placeholder="impulse response (wav, flac)" onChange={(file) => set({ file })} />
        break
      case 'vst':
        editor = (
          <>
            <FileEditor
              label="Plug-in"
              kind="vst"
              value={slot.library}
              placeholder="C:\...\plugin.vst3"
              onChange={(library) => set({ library })}
              extra={{ label: 'Options', value: slot.extra, placeholder: 'saved automatically from the plug-in panel', onChange: (extra) => set({ extra }) }}
            />
            <button className="btn small" disabled={!slot.library.trim()} onClick={onOpenPanel}>
              Open plug-in panel
            </button>
          </>
        )
        break
      case 'copy':
        editor = <TextEditor label="Mix" value={slot.expr} placeholder="L=0.5*L+0.5*R R=0.5*L+0.5*R" onChange={(expr) => set({ expr })} />
        break
      case 'custom':
        editor = <TextEditor label="Lines" multiline value={slot.line} placeholder="any Equalizer APO config line" onChange={(line) => set({ line })} />
        break
    }
  }

  return (
    <div
      className={`fl-slot${empty ? ' empty' : ''}${open ? ' open' : ''}${dragging ? ' dragging' : ''}${dropTarget ? ' drop-target' : ''}`}
      onDragOver={(e) => {
        e.preventDefault() // allow dropping here
        e.dataTransfer.dropEffect = 'move'
      }}
      onDragEnter={onDragEnter}
      onDrop={(e) => {
        e.preventDefault()
        onDrop()
      }}
    >
      <div
        className="fl-slot-row"
        draggable
        title={empty ? undefined : 'Drag onto another slot to swap them'}
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('text/plain', String(index))
          onDragStart()
        }}
        onDragEnd={onDragEnd}
      >
        <button className="fl-caret" disabled={empty} onClick={onToggleOpen} title={open ? 'Close editor' : 'Open editor'}>
          {open ? '▾' : '▸'}
        </button>
        <div className="fl-slot-name" onClick={() => setMenu(!menu)} title="Click to choose the effect">
          {empty ? <i>Slot {index + 1}</i> : <span className="fx-name">{effectLabel(slot.type)}</span>}
          {!empty && !open && <span className="fx-summary">{summary(slot)}</span>}
        </div>
        {menu && <EffectMenu current={slot.type} onPick={pick} onClose={() => setMenu(false)} />}

        <button
          className={`fl-roundbtn${panelOpen ? ' on' : ''}`}
          disabled={empty}
          title={isVst ? (panelOpen ? 'Plug-in panel is open (click to bring it to the front)' : 'Open the plug-in panel') : 'Edit'}
          onClick={isVst ? onOpenPanel : onToggleOpen}
        >
          <Icon name="window" size={11} />
        </button>
        <button className={`fl-slot-led${slot.enabled && !empty ? ' on' : ''}`} disabled={empty} title="Enable / disable this effect" onClick={() => set({ enabled: !slot.enabled })} />
      </div>
      {editor && <div className="fl-slot-editor">{editor}</div>}
    </div>
  )
}
