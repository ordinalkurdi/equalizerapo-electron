import type { ReactNode } from 'react'
import type { ReactElement } from 'react'
import { useEffect, useState, useRef } from 'react'
import type { PhysicalDevice, Slot, Strip } from '../../../shared/types'
import { stripToConfig } from '../../../shared/configWriter'
import type { VstPlugin } from '../../../shared/plugins'
import { Icon } from './Icons'
import { SlotRow } from './SlotRow'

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
        <span className="fl-title">{strip ? `Mixer - ${strip.name}` : 'Mixer'}</span>
        <div className="fl-wc">
          <button onClick={() => win('minimize')} title="Minimize">
            <Icon name="min" size={11} />
          </button>
          <button onClick={() => win('maximize')} title="Maximize">
            <Icon name="max" size={11} />
          </button>
          <button className="close" onClick={() => win('close')} title="Close">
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
            title="Choose the device the effects are applied to (a playback device or a microphone)"
          >
            <option value="">(none)</option>
            {strip?.physicalId && p.devices.length > 0 && !p.devices.some((d) => d.id === strip.physicalId) && (
              // the strip's device is unplugged: keep showing it instead of falling back to "(none)"
              <option value={strip.physicalId}>{strip.physicalName || 'Device'} (not connected)</option>
            )}
            <optgroup label="Playback devices">
              {outputs.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </optgroup>
            <optgroup label="Microphones">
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
          title="Write these effects to Equalizer APO now (installs or repairs the APO on the device if needed)"
        >
          {p.applying ? 'Applying...' : 'Apply to APO'}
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
            + Add slot
          </button>
        )}
      </div>

      <div className="fl-listen-label">Listen</div>
      <div className="fl-bottomrow">
        <button
          className={`fl-roundbtn big${strip?.listenId ? ' on' : ''}`}
          title={strip?.listenId ? 'Stop listening' : 'Listen to this device'}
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
          title={
            asio
              ? 'ASIO: the sound is played directly on an ASIO driver (click for a normal Windows output)'
              : 'Click to listen directly on an ASIO driver instead of a Windows output'
          }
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
            title={
              asio
                ? 'Play the sound of this device with its effects directly on an ASIO driver'
                : 'Play the sound of this device with its effects on an output of your choice, to listen to it'
            }
          >
            <option value="">{asio && p.asioDrivers.length === 0 ? '(no ASIO driver found)' : '(off)'}</option>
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
        <span>Volume</span>
        <input
          type="range"
          min={-60}
          max={6}
          step={0.5}
          disabled={!strip?.listenId}
          value={listenVol}
          title="Volume of the Listen output (double-click = 0 dB). The effects and what applications hear are not changed."
          onChange={(e) => p.onListenVolume(+e.target.value)}
          onDoubleClick={() => p.onListenVolume(0)}
        />
        <span className="fl-listenvolval">{listenVol <= -60 ? 'mute' : `${listenVol > 0 ? '+' : ''}${listenVol.toFixed(1)} dB`}</span>
      </div>

      <button className="fl-configbtn" disabled={!strip} onClick={() => setShowConfig(!showConfig)}>
        {showConfig ? 'Hide config.txt' : 'Show config.txt'}
      </button>
      {showConfig && strip && <pre className="fl-config">{stripToConfig(strip)}</pre>}
    </aside>
  )
}
