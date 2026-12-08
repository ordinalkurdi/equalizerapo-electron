import type { ReactElement } from 'react'
import { useEffect, useState } from 'react'
import type { ChannelEq, PhysicalDevice, Slot, Strip } from '../../../shared/types'
import { stripToConfig } from '../../../shared/configWriter'
import { EqSection } from './EqSection'
import { Icon } from './Icons'
import { NumField } from './NumField'
import { SlotRow } from './SlotRow'

interface Props {
  strip: Strip | null
  devices: PhysicalDevice[]
  hint: string
  openPanels: Set<string>
  onChooseDevice: (device: PhysicalDevice | null) => void
  onSlotChange: (index: number, slot: Slot) => void
  onEqChange: (eq: ChannelEq) => void
  onPatch: (patch: Partial<Strip>) => void
  onOpenPanel: (index: number) => void
}

const LATENCIES = [10, 20, 40, 80, 160, 320]

export function FlRightPanel(p: Props): ReactElement {
  const { strip } = p
  const [open, setOpen] = useState<number | null>(null)
  const [showConfig, setShowConfig] = useState(false)
  const [delayOpen, setDelayOpen] = useState(false)
  useEffect(() => {
    setOpen(null)
    setDelayOpen(false)
  }, [strip?.id])

  const outputs = p.devices.filter((d) => d.kind === 'output')
  const inputs = p.devices.filter((d) => d.kind === 'input')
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
            title="Choose the real device. An output creates a virtual output device, an input a virtual input device."
          >
            <option value="">(none)</option>
            <optgroup label="Outputs - creates a virtual output device">
              {outputs.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </optgroup>
            <optgroup label="Inputs - creates a virtual input device">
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

      <div className="fl-slots">
        {strip?.slots.map((slot, i) => (
          <SlotRow
            key={i}
            index={i}
            slot={slot}
            open={open === i}
            panelOpen={p.openPanels.has(`${strip.id}:${i}`)}
            onToggleOpen={() => setOpen(open === i ? null : i)}
            onChange={(s) => p.onSlotChange(i, s)}
            onOpenPanel={() => p.onOpenPanel(i)}
          />
        ))}
      </div>

      {strip && <EqSection eq={strip.eq} onChange={p.onEqChange} />}

      <div className="fl-bottomrow">
        <span className="fl-roundbtn big static">
          <Icon name="clock" size={13} />
        </span>
        <div className="fl-select grow">
          <select disabled={!strip} value={strip?.latencyMs ?? 40} onChange={(e) => p.onPatch({ latencyMs: +e.target.value })} title="Latency of the audio stream: lower = faster, higher = safer">
            {LATENCIES.map((l) => (
              <option key={l} value={l}>
                {l === 40 ? '40 ms (default)' : `${l} ms`}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="fl-bottomrow">
        <span className="fl-roundbtn big static">
          <Icon name="out" size={13} />
        </span>
        <div className="fl-select grow">
          <select disabled value="v" title="The virtual device that applications can use">
            <option value="v">{strip && strip.physicalId ? strip.name : '(none)'}</option>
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
