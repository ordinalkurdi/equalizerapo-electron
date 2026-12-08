import type { ReactElement } from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppState, EngineStatus, PhysicalDevice, Slot, Strip } from '../../shared/types'
import { defaultName, newStrip } from '../../shared/effects'
import { setLevels } from './levelStore'
import { FlRightPanel } from './components/FlRightPanel'
import { FlStrip } from './components/FlStrip'

const uid = (): string => Math.random().toString(36).slice(2, 10)

export function App(): ReactElement {
  const [state, setState] = useState<AppState | null>(null)
  const [devices, setDevices] = useState<PhysicalDevice[]>([])
  const [presets, setPresets] = useState<string[]>([])
  const [status, setStatus] = useState<EngineStatus | null>(null)
  const [message, setMessage] = useState('')
  const [hint, setHint] = useState('')
  const [confirmDelete, setConfirmDelete] = useState('')
  const [saveName, setSaveName] = useState<string | null>(null) // preset name dialog
  const [openPanels, setOpenPanels] = useState<Set<string>>(new Set()) // 'stripId:slot' of open plug-in windows
  const stateRef = useRef<AppState | null>(null)
  stateRef.current = state
  const loaded = useRef(false)

  const flash = useCallback((m: string) => {
    setMessage(m)
    window.setTimeout(() => setMessage((cur) => (cur === m ? '' : cur)), 7000)
  }, [])

  // ---- load + subscriptions ------------------------------------------------------------------------
  useEffect(() => {
    const s = window.studio
    void s.loadState().then((st) => {
      setState(st)
      loaded.current = true
    })
    void s.devices().then(setDevices)
    void s.presets().then(setPresets)
    void s.status().then(setStatus)
    const offs = [
      s.onLevels(setLevels),
      s.onStatus(setStatus),
      s.onMessage(flash),
      s.onPanelState((id, slot, extra) =>
        setState((cur) =>
          cur
            ? {
                ...cur,
                strips: cur.strips.map((x) =>
                  x.id === id ? { ...x, slots: x.slots.map((sl, k) => (k === slot && sl.type === 'vst' ? { ...sl, extra } : sl)) } : x
                )
              }
            : cur
        )
      ),
      s.onPanelClosed((id, slot) =>
        setOpenPanels((cur) => {
          const n = new Set(cur)
          n.delete(`${id}:${slot}`)
          return n
        })
      ),
      s.onAssigned((id, virtualId) =>
        setState((cur) => (cur ? { ...cur, strips: cur.strips.map((x) => (x.id === id ? { ...x, virtualId } : x)) } : cur))
      )
    ]
    return () => offs.forEach((o) => o())
  }, [flash])

  // ---- debounced save --------------------------------------------------------------------------------
  useEffect(() => {
    if (!state || !loaded.current) return
    const t = window.setTimeout(() => void window.studio.saveState(state), 250)
    return () => window.clearTimeout(t)
  }, [state])

  const strips = state?.strips ?? []
  const selected = strips.find((s) => s.id === state?.selected) ?? null

  const patchStrip = useCallback((id: string, patch: Partial<Strip> | ((s: Strip) => Partial<Strip>)) => {
    setState((cur) =>
      cur ? { ...cur, strips: cur.strips.map((s) => (s.id === id ? { ...s, ...(typeof patch === 'function' ? patch(s) : patch) } : s)) } : cur
    )
  }, [])

  // ---- actions -----------------------------------------------------------------------------------------
  const addStrip = (): void => {
    const s = newStrip(strips.length, uid())
    setState({ strips: [...strips, s], selected: s.id })
  }

  const deleteStrip = async (id: string): Promise<void> => {
    await window.studio.release(id)
    setState((cur) => {
      if (!cur) return cur
      const rest = cur.strips.filter((s) => s.id !== id)
      return { strips: rest, selected: rest[0]?.id ?? '' }
    })
  }

  const renameStrip = (s: Strip, name: string): void => {
    const n = name.trim()
    patchStrip(s.id, n
      ? { name: n, customName: true }
      : { customName: false, name: s.physicalName ? defaultName(s.kind, s.physicalName) : `Insert ${strips.indexOf(s) + 1}` })
  }

  /** choosing a device creates/assigns the virtual device and starts the engine for it */
  const chooseDevice = async (s: Strip, dev: PhysicalDevice | null): Promise<void> => {
    const next: Strip = {
      ...s,
      physicalId: dev?.id ?? '',
      physicalName: dev?.name ?? '',
      kind: dev?.kind ?? s.kind,
      virtualId: '',
      name: s.customName ? s.name : dev ? defaultName(dev.kind, dev.name) : `Insert ${strips.indexOf(s) + 1}`
    }
    const nextState: AppState = { strips: strips.map((x) => (x.id === s.id ? next : x)), selected: state!.selected }
    setState(nextState)
    await window.studio.saveState(nextState) // the controller needs the new state before it assigns
    if (!dev) {
      await window.studio.release(s.id)
      setHint('')
      return
    }
    const r = await window.studio.assign(next)
    if (r.ok) {
      patchStrip(s.id, { virtualId: r.virtualId ?? '' })
      setHint('')
      flash(
        r.apo
          ? `Microphone effects are active on "${next.physicalName}". Applications that record from it hear the processed sound (restart a recording app once).`
          : `Virtual ${next.kind} device "${next.name}" is active.${r.renamed ? '' : ' (Windows name unchanged - run as administrator to rename.)'}`
      )
    } else {
      setHint(`Could not create the virtual device: ${r.error}`)
      flash(r.error ?? 'Could not create the virtual device')
    }
    void window.studio.status().then(setStatus)
  }

  const openPanel = async (s: Strip, slotIndex: number): Promise<void> => {
    const slot = s.slots[slotIndex]
    if (slot.type !== 'vst') return
    try {
      await window.studio.openPanel(s.id, slotIndex, slot.library, slot.extra)
      setOpenPanels((cur) => new Set(cur).add(`${s.id}:${slotIndex}`))
    } catch (e) {
      flash(`Plug-in panel: ${(e as Error).message}`)
    }
  }

  const applyPreset = async (s: Strip, name: string): Promise<void> => {
    const p = await window.studio.loadPreset(name)
    if (p) patchStrip(s.id, { slots: p.slots, volumeDb: p.volumeDb, preset: name })
  }

  const savePreset = async (name: string): Promise<void> => {
    if (!selected) return
    if (await window.studio.savePreset(name, selected)) {
      patchStrip(selected.id, { preset: name.trim() })
      setPresets(await window.studio.presets())
      flash(`Preset "${name.trim()}" saved.`)
    }
  }

  if (!state) return <div className="loading">Loading...</div>

  const virtualHint =
    hint ||
    (selected?.physicalId && selected.kind === 'input'
      ? `Microphone: the effects are applied directly to "${selected.physicalName}", like in Equalizer APO. Apps that record from it hear the result.`
      : selected?.physicalId
      ? `Virtual ${selected.kind} device: "${selected.name}". Apps use it; the effects below only affect it.`
      : 'Choose a device: an output creates a virtual output device, a microphone gets the effects directly.')

  return (
    <div className="app">
      <div className="main">
        <section className="fl-left">
          <div className="fl-topbar">
            <button className="fl-appicon" title="Equalizer APO Studio" />
            <button className="fl-plus" onClick={addStrip} title="Add a virtual device">
              +
            </button>
            <div className="fl-select preset">
              <select
                disabled={!selected}
                value={selected?.preset ?? ''}
                title="Preset of the selected strip"
                onChange={(e) => selected && e.target.value && void applyPreset(selected, e.target.value)}
              >
                <option value="">{presets.length ? '(preset)' : '(no presets yet)'}</option>
                {presets.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </div>
            <button className="fl-savepreset" disabled={!selected} title="Save the effects of the selected strip as a preset" onClick={() => selected && setSaveName(selected.preset || '')}>
              Save
            </button>
            <button className="fl-savepreset danger" disabled={!selected} title="Delete the selected virtual device" onClick={() => selected && (confirmDelete === selected.id ? (setConfirmDelete(''), void deleteStrip(selected.id)) : setConfirmDelete(selected.id))}>
              {selected && confirmDelete === selected.id ? 'Really?' : 'Delete'}
            </button>
          </div>

          <div className="fl-strips">
            {strips.map((s, i) => (
              <FlStrip
                key={s.id}
                strip={s}
                index={i}
                selected={s.id === state.selected}
                onSelect={() => state.selected !== s.id && setState({ ...state, selected: s.id })}
                onChange={(p) => patchStrip(s.id, p)}
                onRename={(n) => renameStrip(s, n)}
              />
            ))}
            <button className="fl-plus-side" onClick={addStrip} title="Add a virtual device">
              +
            </button>
          </div>
        </section>

        <FlRightPanel
          strip={selected}
          devices={devices}
          hint={virtualHint}
          openPanels={openPanels}
          onChooseDevice={(d) => selected && void chooseDevice(selected, d)}
          onSlotChange={(i, slot: Slot) => selected && patchStrip(selected.id, (s) => ({ slots: s.slots.map((x, k) => (k === i ? slot : x)) }))}
          onEqChange={(eq) => selected && patchStrip(selected.id, { eq })}
          onPatch={(patch) => selected && patchStrip(selected.id, patch)}
          onOpenPanel={(i) => selected && void openPanel(selected, i)}
        />
      </div>

      <footer className="statusbar">
        <span className="msg">{message || 'Click + to add a virtual device, then pick the real device on the right.'}</span>
        <span className={`chip${status && !status.driverInstalled ? ' warn' : ''}`}>
          {status
            ? status.engine === 'mock'
              ? 'Demo engine (no audio)'
              : status.driverInstalled
                ? `Driver OK - ${status.poolFree} of ${status.poolTotal} virtual endpoints free`
                : 'Virtual audio driver not installed'
            : ''}
        </span>
      </footer>

      {saveName !== null && (
        <div className="modal" onPointerDown={() => setSaveName(null)}>
          <form
            className="dialog"
            onPointerDown={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault()
              if (saveName.trim()) void savePreset(saveName)
              setSaveName(null)
            }}
          >
            <div>Save the effects of this strip as a preset</div>
            <input autoFocus value={saveName} placeholder="Preset name" onChange={(e) => setSaveName(e.target.value)} />
            <div className="dialog-buttons">
              <button type="button" className="btn" onClick={() => setSaveName(null)}>
                Cancel
              </button>
              <button type="submit" className="btn primary">
                Save
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}
