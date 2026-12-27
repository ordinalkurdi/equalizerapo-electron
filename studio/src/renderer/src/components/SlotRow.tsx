import type { ReactElement } from 'react'
import { useState } from 'react'
import type { EffectType, Slot } from '../../../shared/types'
import { EFFECTS, emptySlot, newUid } from '../../../shared/effects'
import type { VstPlugin } from '../../../shared/plugins'
import { slotLines } from '../../../shared/configWriter'
import { DelayEditor, NoiseEditor, FileEditor, GraphicEditor, PeqEditor, PreampEditor, TextEditor } from './Editors'
import { ContextMenu } from './ContextMenu'
import { EffectMenu } from './EffectMenu'
import { Icon } from './Icons'
import { useT, type I18n } from '../i18n'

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

function summary(slot: Slot, t: I18n['t']): string {
  switch (slot.type) {
    case null:
      return ''
    case 'peq':
      return t('slot.bands', { count: slot.bands.filter((b) => b.on).length })
    case 'graphic':
      return slot.gains.some((g) => g !== 0) ? t('slot.customCurve') : t('slot.flat')
    case 'vst':
      return slot.library.split(/[\\/]/).pop()?.replace(/\.(vst3|dll)$/i, '') ?? ''
    default:
      return slotLines(slot)[0]?.replace(/^[A-Za-z]+:\s*/, '') ?? ''
  }
}

export function SlotRow({ index, slot, open, panelOpen, onToggleOpen, onChange, onOpenPanel, plugins, onRescanPlugins, onMove, onRemove, dragging, dropTarget, onDragStart, onDragEnter, onDrop, onDragEnd }: Props): ReactElement {
  const { t } = useT()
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
        editor = <FileEditor label={t('slot.irFile')} kind="ir" value={slot.file} placeholder={t('slot.irPlaceholder')} onChange={(file) => set({ file })} />
        break
      case 'vst':
        editor = (
          <>
            <FileEditor
              label={t('slot.plugin')}
              kind="vst"
              value={slot.library}
              placeholder={t('slot.pluginPlaceholder')}
              onChange={(library) => set({ library })}
              extra={{ label: t('slot.options'), value: slot.extra, placeholder: t('slot.optionsPlaceholder'), onChange: (extra) => set({ extra }) }}
            />
            <button className="btn small" disabled={!slot.library.trim()} onClick={onOpenPanel}>
              {t('slot.openPanel')}
            </button>
          </>
        )
        break
      case 'copy':
        editor = <TextEditor label={t('slot.mix')} value={slot.expr} placeholder={t('slot.mixPlaceholder')} onChange={(expr) => set({ expr })} />
        break
      case 'custom':
        editor = <TextEditor label={t('slot.lines')} multiline value={slot.line} placeholder={t('slot.linesPlaceholder')} onChange={(line) => set({ line })} />
        break
    }
  }

  const name = slot.type === null ? '' : t(`effect.${slot.type}`)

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
        title={empty ? undefined : t('slot.dragTitle')}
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
        <button className="fl-caret" disabled={empty} onClick={onToggleOpen} title={open ? t('slot.closeEditor') : t('slot.openEditor')}>
          {open ? '▾' : '▸'}
        </button>
        <div
          className="fl-slot-name"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            setPicker(picker ? null : { x: r.left, y: r.bottom })
          }}
          title={t('slot.pickTitle')}
        >
          {empty ? <i>{t('slot.emptyName', { n: index + 1 })}</i> : <span className="fx-name">{name}</span>}
          {!empty && !open && <span className="fx-summary">{summary(slot, t)}</span>}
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
          <button className="fl-minus" title={t('slot.clearTitle')} onClick={clear}>
            −
          </button>
        )}
        <button
          className={`fl-roundbtn${panelOpen ? ' on' : ''}`}
          disabled={empty}
          title={isVst ? (panelOpen ? t('slot.panelOpenTitle') : t('slot.openPanelTitle')) : t('slot.editTitle')}
          onClick={isVst ? onOpenPanel : onToggleOpen}
        >
          <Icon name="window" size={11} />
        </button>
        <button className={`fl-slot-led${slot.enabled && !empty ? ' on' : ''}`} disabled={empty} title={t('slot.enableDisableTitle')} onClick={() => set({ enabled: !slot.enabled })} />
      </div>
      {ctx && (
        <ContextMenu
          x={ctx.x}
          y={ctx.y}
          onClose={() => setCtx(null)}
          items={
            empty
              ? [{ label: t('slot.menuChoose'), onClick: () => setPicker({ x: ctx.x, y: ctx.y }) },
                  { label: t('slot.menuRemove'), onClick: onRemove }
                ]
              : [
                  isVst
                    ? { label: t('slot.menuOpenPanel'), onClick: onOpenPanel, disabled: !(slot.type === 'vst' && slot.library.trim()) }
                    : { label: open ? t('slot.closeEditor') : t('slot.edit'), onClick: onToggleOpen },
                  { label: slot.enabled ? t('slot.menuDisable') : t('slot.menuEnable'), onClick: () => set({ enabled: !slot.enabled }) },
                  { label: t('slot.menuReplace'), onClick: () => setPicker({ x: ctx.x, y: ctx.y }) },
                  { label: t('slot.menuClear'), onClick: clear },
                  { separator: true },
                  { label: t('slot.menuMoveUp'), onClick: () => onMove(-1), disabled: index === 0 },
                  { label: t('slot.menuMoveDown'), onClick: () => onMove(1) }
                ]
          }
        />
      )}
      {editor && <div className="fl-slot-editor">{editor}</div>}
    </div>
  )
}
