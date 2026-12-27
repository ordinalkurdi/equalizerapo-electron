import type { ReactNode } from 'react'
import type { ReactElement } from 'react'
import { useEffect, useState, useRef } from 'react'
import type { PhysicalDevice, Slot, Strip } from '../../../shared/types'
import { stripToConfig } from '../../../shared/configWriter'
import type { VstPlugin } from '../../../shared/plugins'
import { Icon } from './Icons'
import { SlotRow } from './SlotRow'
import { useT } from '../i18n'

interface Props {
  strip: Strip | null
  devices: PhysicalDevice[]
  hint: string
  openPanels: Set<string>
  applying: boolean
  onApply: () => void
  onChooseDevice: (device: PhysicalDevice | null) => void
  onSlotChange: (index: number, slot: Slot) => void
  /** installed ASIO drivers (only shown while the strip's ASIO switch is on) */
  asioDrivers: string[]
  /** volume of the Listen output in dB */
  onListenVolume: (db: number) => void
  /** device = null stops listening; `asio` = the backend the choice belongs to (the switch flips it with device = null) */
  onChooseListen: (device: PhysicalDevice | null, asio: boolean) => void
  onPatch: (patch: Partial<Strip>) => void
  onOpenPanel: (index: number) => void
  onSwapSlots: (a: number, b: number) => void
  onAddSlot: () => void
  presetBar: ReactNode
  onRemoveSlot: (index: number) => void
  plugins: VstPlugin[]
  onRescanPlugins: () => Promise<void>
}

export function FlRightPanel(p: Props): ReactElement {
  const { t } = useT()
  const { strip } = p
  const [open, setOpen] = useState<number | null>(null)
  const lastListen = useRef('')
  const [showConfig, setShowConfig] = useState(false)
  const [dragFrom, setDragFrom] = useState<number | null>(null)
  const [dragOver, setDragOver] = useState<number | null>(null)
  useEffect(() => {
    setOpen(null)
  }, [strip?.id])

  const outputs = p.devices.filter((d) => d.kind === 'output')
  const inputs = p.devices.filter((d) => d.kind === 'input')
  const asio = strip?.listenAsio === true
  const listenVol = strip?.listenVolumeDb ?? 0
  // with the ASIO switch on, the choices are the ASIO drivers (id = name) instead of the Windows outputs
  const listenChoices: PhysicalDevice[] = asio
    ? p.asioDrivers.map((name) => ({ id: name, name, kind: 'output' as const }))
    : outputs
  const win = (a: 'minimize' | 'maximize' | 'close'): void => void window.studio.windowControl(a)

  return (
    <aside className="fl-right">
      <div className="fl-titlebar">
        <span className="fl-title">{strip ? t('mixer.titleWith', { name: strip.name }) : t('mixer.title')}</span>
        <div className="fl-wc">
          <button onClick={() => win('minimize')} title={t('mixer.minimize')}>
            <Icon name="min" size={11} />
          </button>
          <button onClick={() => win('maximize')} title={t('mixer.maximize')}>
            <Icon name="max" size={11} />
          </button>
          <button className="close" onClick={() => win('close')} title={t('mixer.close')}>
            <Icon name="close" size={11} />
          </button>
        </div>
      </div>

      <div className="fl-devicerow">
        <span className="fl-iconbox">
          <Icon name={strip?.kind === 'input' ? 'plug' : 'speaker'} size={15} />
        </span>
        <div className="fl-select grow">
          <select
            disabled={!strip}
            value={strip?.physicalId ?? ''}
            onChange={(e) => p.onChooseDevice(p.devices.find((d) => d.id === e.target.value) ?? null)}
            title={t('mixer.deviceTitle')}
          >
            <option value="">{t('mixer.none')}</option>
            {strip?.physicalId && p.devices.length > 0 && !p.devices.some((d) => d.id === strip.physicalId) && (
              // the strip's device is unplugged: keep showing it instead of falling back to "(none)"
              <option value={strip.physicalId}>
                {t('mixer.notConnected', { name: strip.physicalName || t('mixer.deviceFallback') })}
              </option>
            )}
            <optgroup label={t('mixer.playbackDevices')}>
              {outputs.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </optgroup>
            <optgroup label={t('mixer.microphones')}>
              {inputs.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </optgroup>
          </select>
        </div>
      </div>
      <div className="fl-applyrow">
        <button
          className={`fl-applybtn${p.applying ? ' busy' : ''}`}
          disabled={!strip || !strip.physicalId || p.applying}
          onClick={p.onApply}
          title={t('mixer.applyTitle')}
        >
          {p.applying ? t('mixer.applying') : t('mixer.apply')}
        </button>
      </div>
      <div className="fl-hint">{p.hint}</div>

      {p.presetBar}
      <div className="fl-slots">
        {strip?.slots.map((slot, i) => (
          <SlotRow
            key={slot.uid}
            index={i}
            slot={slot}
            open={open === i}
            panelOpen={p.openPanels.has(`${strip.id}:${slot.uid}`)}
            dragging={dragFrom === i}
            dropTarget={dragFrom !== null && dragOver === i && dragFrom !== i}
            onDragStart={() => setDragFrom(i)}
            onDragEnter={() => setDragOver(i)}
            onDragEnd={() => {
              setDragFrom(null)
              setDragOver(null)
            }}
            onDrop={(carried) => {
              const from = carried ?? dragFrom // the index travels with the drag, so a re-render can not lose it
              if (from !== null && from !== i) {
                p.onSwapSlots(from, i)
                setOpen(open === from ? i : open === i ? from : open) // the open editor follows its slot
              }
              setDragFrom(null)
              setDragOver(null)
            }}
            onToggleOpen={() => setOpen(open === i ? null : i)}
            onChange={(s) => p.onSlotChange(i, s)}
            onOpenPanel={() => p.onOpenPanel(i)}
            plugins={p.plugins}
            onRescanPlugins={p.onRescanPlugins}
            onRemove={() => {
              p.onRemoveSlot(i)
              setOpen(null)
            }}
            onMove={(delta) => {
              if (i + delta >= strip.slots.length) return
              p.onSwapSlots(i, i + delta)
              setOpen(open === i ? i + delta : open === i + delta ? i : open) // the open editor follows its slot
            }}
          />
        ))}
        {strip && (
          <button className="fl-addslot" disabled={strip.slots.length >= 32} onClick={p.onAddSlot}>
            {t('mixer.addSlot')}
          </button>
        )}
      </div>

      <div className="fl-listen-label">{t('mixer.listen')}</div>
      <div className="fl-bottomrow">
        <button
          className={`fl-roundbtn big${strip?.listenId ? ' on' : ''}`}
          title={strip?.listenId ? t('mixer.listenStop') : t('mixer.listenStart')}
          disabled={!strip || !strip.physicalId}
          onClick={() => {
            if (!strip) return
            if (strip.listenId) {
              lastListen.current = strip.listenId
              p.onChooseListen(null, asio)
              return
            }
            const choices = listenChoices.filter((d) => !(!asio && strip.kind === 'output' && d.id === strip.physicalId))
            const device = choices.find((d) => d.id === lastListen.current) ?? choices[0]
            if (device) p.onChooseListen(device, asio)
          }}
        >
          <Icon name="out" size={13} />
        </button>
        <button
          className={`fl-asioswitch${asio ? ' on' : ''}`}
          role="switch"
          aria-checked={asio}
          disabled={!strip || !strip.physicalId}
          title={asio ? t('mixer.asioOnTitle') : t('mixer.asioOffTitle')}
          onClick={() => {
            if (!strip) return
            lastListen.current = ''
            p.onChooseListen(null, !asio) // stops the current stream and switches the backend
          }}
        >
          <span className="fl-asioknob" />
          <span className="fl-asiolabel">ASIO</span>
        </button>
        <div className="fl-select grow">
          <select
            disabled={!strip || !strip.physicalId || (asio && p.asioDrivers.length === 0)}
            value={strip?.listenId ?? ''}
            onChange={(e) => p.onChooseListen(listenChoices.find((d) => d.id === e.target.value) ?? null, asio)}
            title={asio ? t('mixer.listenSelectAsioTitle') : t('mixer.listenSelectTitle')}
          >
            <option value="">{asio && p.asioDrivers.length === 0 ? t('mixer.noAsio') : t('mixer.off')}</option>
            {listenChoices
              .filter((d) => !(!asio && strip?.kind === 'output' && d.id === strip.physicalId))
              .map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
          </select>
        </div>
      </div>

      <div className="fl-listenvol">
        <span>{t('mixer.volume')}</span>
        <input
          type="range"
          min={-60}
          max={6}
          step={0.5}
          disabled={!strip?.listenId}
          value={listenVol}
          title={t('mixer.listenVolumeTitle')}
          onChange={(e) => p.onListenVolume(+e.target.value)}
          onDoubleClick={() => p.onListenVolume(0)}
        />
        <span className="fl-listenvolval">{listenVol <= -60 ? t('mixer.mute') : `${listenVol > 0 ? '+' : ''}${listenVol.toFixed(1)} dB`}</span>
      </div>

      <button className="fl-configbtn" disabled={!strip} onClick={() => setShowConfig(!showConfig)}>
        {showConfig ? t('mixer.hideConfig') : t('mixer.showConfig')}
      </button>
      {showConfig && strip && <pre className="fl-config">{stripToConfig(strip)}</pre>}
    </aside>
  )
}
