import type { ReactElement } from 'react'
import { useEffect, useState } from 'react'
import type { ApoState, PhysicalDevice, Slot, Strip } from '../../../shared/types'
import { stripToConfig } from '../../../shared/configWriter'
import type { VstPlugin } from '../../../shared/plugins'
import { Icon } from './Icons'
import { NumField } from './NumField'
import { SlotRow } from './SlotRow'

interface Props {
  strip: Strip | null
  devices: PhysicalDevice[]
  hint: string
  /** what Windows does with the selected strip's device (null: not known yet) */
  apo: ApoState | null
  applyingApo: boolean
  /** installs / repairs the APO on the strip's device by hand */
  onApplyToApo: () => void
  openPanels: Set<string>
  onChooseDevice: (device: PhysicalDevice | null) => void
  onSlotChange: (index: number, slot: Slot) => void
  onChooseListen: (device: PhysicalDevice | null) => void
  onPatch: (patch: Partial<Strip>) => void
  onOpenPanel: (index: number) => void
  onSwapSlots: (a: number, b: number) => void
  plugins: VstPlugin[]
  onRescanPlugins: () => Promise<void>
}

export function FlRightPanel(p: Props): ReactElement {
  const { strip } = p
  const [open, setOpen] = useState<number | null>(null)
  const [showConfig, setShowConfig] = useState(false)
  const [delayOpen, setDelayOpen] = useState(false)
  const [dragFrom, setDragFrom] = useState<number | null>(null)
  const [dragOver, setDragOver] = useState<number | null>(null)
  useEffect(() => {
    setOpen(null)
    setDelayOpen(false)
  }, [strip?.id])

  const outputs = p.devices.filter((d) => d.kind === 'output')
  const inputs = p.devices.filter((d) => d.kind === 'input')
  const win = (a: 'minimize' | 'maximize' | 'close'): void => void window.studio.windowControl(a)

  // The automatic apply can miss (a device added while the app ran, a refused administrator prompt, an APO that
  // Windows no longer loads), so the row below always offers the manual way in.
  const connected = !!strip?.physicalId && (p.devices.length === 0 || p.devices.some((d) => d.id === strip.physicalId))
  const apoText = !connected ? 'Device not connected' : !p.apo ? 'Checking...' : p.apo.applied ? 'Applied' : p.apo.needsRepair ? 'Needs repair' : 'Not applied yet'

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
        <button className={`fl-roundbtn big${strip && strip.delayMs > 0 && strip.delayOn ? ' on' : ''}`} disabled={!strip} title="Delay of this device" onClick={() => setDelayOpen(!delayOpen)}>
          <Icon name="clock" size={13} />
        </button>
      </div>
      {delayOpen && strip && (
        <div className="fl-delayrow">
          <span>Delay</span>
          <NumField value={strip.delayMs} min={0} max={5000} digits={2} onChange={(delayMs) => p.onPatch({ delayMs, delayOn: true })} />
          <span>ms</span>
          <label>
            <input type="checkbox" checked={strip.delayOn} onChange={(e) => p.onPatch({ delayOn: e.target.checked })} /> on
          </label>
        </div>
      )}
      <div className="fl-hint">{p.hint}</div>
      {strip?.physicalId && (
        <div className="fl-aporow">
          <span className={`fl-apostate${p.apo?.applied ? ' ok' : p.apo && !p.apo.applied ? ' warn' : ''}`}>{apoText}</span>
          <button
            className={`fl-apobtn${p.apo && !p.apo.applied ? ' attention' : ''}`}
            disabled={!connected || p.applyingApo}
            onClick={p.onApplyToApo}
            title={
              connected
                ? 'Install or repair Equalizer APO on this device so the effects really reach the sound (administrator prompt)'
                : 'Plug the device in first'
            }
          >
            {p.applyingApo ? 'Applying...' : p.apo?.applied ? 'Re-apply' : 'Apply to APO'}
          </button>
        </div>
      )}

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
            onMove={(delta) => {
              p.onSwapSlots(i, i + delta)
              setOpen(open === i ? i + delta : open === i + delta ? i : open) // the open editor follows its slot
            }}
          />
        ))}
      </div>

      <div className="fl-listen-label">Listen</div>
      <div className="fl-bottomrow">
        <span className="fl-roundbtn big static">
          <Icon name="out" size={13} />
        </span>
        <div className="fl-select grow">
          <select
            disabled={!strip || !strip.physicalId}
            value={strip?.listenId ?? ''}
            onChange={(e) => p.onChooseListen(outputs.find((d) => d.id === e.target.value) ?? null)}
            title="Play the sound of this device with its effects on an output of your choice, to listen to it"
          >
            <option value="">(off)</option>
            {outputs
              .filter((d) => !(strip?.kind === 'output' && d.id === strip.physicalId))
              .map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
          </select>
        </div>
      </div>

      <button className="fl-configbtn" disabled={!strip} onClick={() => setShowConfig(!showConfig)}>
        {showConfig ? 'Hide config.txt' : 'Show config.txt'}
      </button>
      {showConfig && strip && <pre className="fl-config">{stripToConfig(strip)}</pre>}
    </aside>
  )
}
