import type { ReactElement } from 'react'
import { useState } from 'react'
import type { EffectType, Slot } from '../../../shared/types'
import { EFFECTS, effectLabel, emptySlot, newUid } from '../../../shared/effects'
import type { VstPlugin } from '../../../shared/plugins'
import { slotLines } from '../../../shared/configWriter'
import { DelayEditor, NoiseEditor, FileEditor, GraphicEditor, PeqEditor, PreampEditor, TextEditor } from './Editors'
import { ContextMenu } from './ContextMenu'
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
  plugins: VstPlugin[]
  onRescanPlugins: () => Promise<void>
  /** move the slot up (-1) or down (+1) */
  onMove: (delta: -1 | 1) => void
  onRemove: () => void
  /** drag and drop: dropping a slot on another one swaps them */
  dragging: boolean
  dropTarget: boolean
  onDragStart: () => void
  onDragEnter: () => void
  /** `from` = the index carried by the drag itself (the parent's state is only a fallback) */
  onDrop: (from: number | null) => void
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

export function SlotRow({ index, slot, open, panelOpen, onToggleOpen, onChange, onOpenPanel, plugins, onRescanPlugins, onMove, onRemove, dragging, dropTarget, onDragStart, onDragEnter, onDrop, onDragEnd }: Props): ReactElement {
  const [picker, setPicker] = useState<{ x: number; y: number } | null>(null)
  const [ctx, setCtx] = useState<{ x: number; y: number } | null>(null)
  const empty = slot.type === null
  const isVst = slot.type === 'vst'
  const set = (p: Partial<Slot>): void => onChange({ ...slot, ...p } as Slot) // keeps the discriminated union intact

  const pick = (t: EffectType | null): void => {
    setPicker(null)
    if (t === slot.type) return
    onChange(t === null ? emptySlot() : { ...EFFECTS.find((x) => x.type === t)!.create(), enabled: true })
  }

  // a new uid whenever the plug-in changes: an open panel of the old plug-in is closed by the owner of the state
  const pickPluginPath = (library: string): void => {
    setPicker(null)
    onChange({ type: 'vst', enabled: true, uid: newUid(), library, extra: '' })
  }

  const browse = async (): Promise<void> => {
    setPicker(null)
    const file = await window.studio.pickFile('vst')
    if (file) pickPluginPath(file)
  }

  const clear = (): void => onChange(emptySlot())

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
      case 'rnnoise':
        editor = <NoiseEditor slot={slot} set={set} />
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
        const n = parseInt(e.dataTransfer.getData('text/plain'), 10)
        onDrop(Number.isInteger(n) ? n : null)
      }}
    >
      <div
        className="fl-slot-row"
        draggable
        title={empty ? undefined : 'Drag onto another slot to swap them'}
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('text/plain', String(index))
          // changing the DOM inside dragstart can make Chromium cancel the drag: update the highlight right after it
          window.setTimeout(onDragStart, 0)
        }}
        onDragEnd={onDragEnd}
        onContextMenu={(e) => {
          e.preventDefault()
          setCtx({ x: e.clientX, y: e.clientY })
        }}
      >
        <button className="fl-caret" disabled={empty} onClick={onToggleOpen} title={open ? 'Close editor' : 'Open editor'}>
          {open ? '▾' : '▸'}
        </button>
        <div
          className="fl-slot-name"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            setPicker(picker ? null : { x: r.left, y: r.bottom })
          }}
          title="Click to choose an effect or a plug-in"
        >
          {empty ? <i>Slot {index + 1}</i> : <span className="fx-name">{effectLabel(slot.type)}</span>}
          {!empty && !open && <span className="fx-summary">{summary(slot)}</span>}
        </div>
        {picker && (
          <EffectMenu
            anchor={picker}
            current={slot.type}
            currentLibrary={slot.type === 'vst' ? slot.library : ''}
            plugins={plugins}
            onPickEffect={pick}
            onPickPlugin={(p) => pickPluginPath(p.path)}
            onBrowse={() => void browse()}
            onRescan={onRescanPlugins}
            onClose={() => setPicker(null)}
          />
        )}

        {!empty && (
          <button className="fl-minus" title="Clear this slot" onClick={clear}>
            −
          </button>
        )}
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
      {ctx && (
        <ContextMenu
          x={ctx.x}
          y={ctx.y}
          onClose={() => setCtx(null)}
          items={
            empty
              ? [{ label: 'Choose effect or plug-in...', onClick: () => setPicker({ x: ctx.x, y: ctx.y }) },
                  { label: 'Remove slot', onClick: onRemove }
                ]
              : [
                  isVst
                    ? { label: 'Open plug-in panel', onClick: onOpenPanel, disabled: !(slot.type === 'vst' && slot.library.trim()) }
                    : { label: open ? 'Close editor' : 'Edit', onClick: onToggleOpen },
                  { label: slot.enabled ? 'Disable' : 'Enable', onClick: () => set({ enabled: !slot.enabled }) },
                  { label: 'Replace...', onClick: () => setPicker({ x: ctx.x, y: ctx.y }) },
                  { label: 'Clear slot', onClick: clear },
                  { separator: true },
                  { label: 'Move up', onClick: () => onMove(-1), disabled: index === 0 },
                  { label: 'Move down', onClick: () => onMove(1) }
                ]
          }
        />
      )}
      {editor && <div className="fl-slot-editor">{editor}</div>}
    </div>
  )
}
