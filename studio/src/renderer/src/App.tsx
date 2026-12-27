import type { ReactElement } from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppState, EngineStatus, PhysicalDevice, Slot, Strip } from '../../shared/types'
import { Settings } from './components/Settings'
import { emptySlot, newStrip, swapSlots } from '../../shared/effects'
import type { VstPlugin } from '../../shared/plugins'
import { setLevels } from './levelStore'
import { FlRightPanel } from './components/FlRightPanel'
import { FlStrip } from './components/FlStrip'
import { useT } from './i18n'

const uid = (): string => Math.random().toString(36).slice(2, 10)

export function App(): ReactElement {
  const { t } = useT()
  const [state, setState] = useState<AppState | null>(null)
  const [devices, setDevices] = useState<PhysicalDevice[]>([])
  const [asioDrivers, setAsioDrivers] = useState<string[]>([])
  const [presets, setPresets] = useState<string[]>([])
  const [plugins, setPlugins] = useState<VstPlugin[]>([])
  const [status, setStatus] = useState<EngineStatus | null>(null)
  const [message, setMessage] = useState('')
  const [hint, setHint] = useState('')
  const [confirmDelete, setConfirmDelete] = useState('')
  const [saveName, setSaveName] = useState<string | null>(null) // preset name dialog
  const [confirmPreset, setConfirmPreset] = useState('')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [openPanels, setOpenPanels] = useState<Set<string>>(new Set()) // 'stripId:slot' of open plug-in windows
  const [applying, setApplying] = useState(false)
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
    void s.asioDrivers().then(setAsioDrivers)
    void s.presets().then(setPresets)
    void s.plugins().then(setPlugins)
    void s.status().then(setStatus)
    const offs = [
      s.onLevels(setLevels),
      s.onStatus(setStatus),
      s.onMessage(flash),
      s.onDevices(setDevices),
      s.onPanelState((id, slotKey, extra) =>
        setState((cur) =>
          cur
            ? {
                ...cur,
                strips: cur.strips.map((x) =>
                  x.id === id ? { ...x, slots: x.slots.map((sl) => (sl.uid === slotKey && sl.type === 'vst' ? { ...sl, extra } : sl)) } : x
                )
              }
            : cur
        )
      ),
      s.onPanelClosed((id, slotKey) =>
        setOpenPanels((cur) => {
          const n = new Set(cur)
          n.delete(`${id}:${slotKey}`)
          return n
        })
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
    const s = { ...newStrip(strips.length, uid()), name: t('app.insertName', { n: strips.length + 1 }) }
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
      : { customName: false, name: s.physicalName || t('app.insertName', { n: strips.indexOf(s) + 1 }) })
  }

  /** choosing a device applies the strip's effects to it (Equalizer APO is installed on the device on first use) */
  const chooseDevice = async (s: Strip, dev: PhysicalDevice | null): Promise<void> => {
    const next: Strip = {
      ...s,
      physicalId: dev?.id ?? '',
      physicalName: dev?.name ?? '',
      kind: dev?.kind ?? s.kind,
      listenId: '',
      listenName: '',
      name: s.customName ? s.name : dev ? dev.name : t('app.insertName', { n: strips.indexOf(s) + 1 })
    }
    const nextState: AppState = { strips: strips.map((x) => (x.id === s.id ? next : x)), selected: state!.selected }
    setState(nextState)
    await window.studio.saveState(nextState) // the controller needs the new state before it applies it
    await window.studio.release(s.id) // stop listening to the old device
    if (!dev) {
      setHint('')
      return
    }
    const r = await window.studio.assign(next)
    if (r.ok) {
      setHint('')
      flash(t('app.flashActiveOn', { name: next.physicalName }))
    } else {
      setHint(t('app.hintCouldNotApply', { error: r.error ?? '' }))
      flash(r.error ?? t('app.flashCouldNotApply'))
    }
  }

  /** push the current strip to its device now (also installs / repairs Equalizer APO there if needed) */
  const applyToApo = async (s: Strip): Promise<void> => {
    if (!s.physicalId || applying) return
    setApplying(true)
    try {
      const cur = stateRef.current
      const latest = cur?.strips.find((x) => x.id === s.id) ?? s
      if (cur) await window.studio.saveState(cur) // persist the latest edits before the helper reads the config
      const r = await window.studio.assign(latest)
      if (r.ok) {
        setHint('')
        flash(t('app.flashAppliedTo', { name: latest.physicalName }))
      } else {
        setHint(t('app.hintCouldNotApply', { error: r.error ?? '' }))
        flash(r.error ?? t('app.flashCouldNotApply'))
      }
    } finally {
      setApplying(false)
    }
  }

  /** choosing a listen output plays the strip's processed sound on it (`asio`: directly on an ASIO driver) */
  const chooseListen = async (s: Strip, dev: PhysicalDevice | null, asio: boolean): Promise<void> => {
    if (asio) void window.studio.asioDrivers().then(setAsioDrivers) // pick up a driver installed meanwhile
    const next: Strip = { ...s, listenId: dev?.id ?? '', listenName: dev?.name ?? '', listenAsio: asio }
    const nextState: AppState = { strips: strips.map((x) => (x.id === s.id ? next : x)), selected: state!.selected }
    setState(nextState)
    await window.studio.saveState(nextState)
    const r = await window.studio.listen(next)
    if (!r.ok) {
      flash(r.error ?? t('app.flashCouldNotListen'))
      patchStrip(s.id, { listenId: '', listenName: '' })
    } else if (dev) flash(t('app.flashListening', { name: s.name, output: dev.name, asio: asio ? t('app.flashListeningAsio') : '' }))
  }

  const openPanel = async (s: Strip, slotIndex: number): Promise<void> => {
    const slot = s.slots[slotIndex]
    if (slot.type !== 'vst') return
    try {
      // the slot's uid (not its position) identifies the panel, so slots can be swapped while it is open;
      // the strip's device is the audio source that makes the plug-in's meters react
      await window.studio.openPanel({
        stripId: s.id,
        slotKey: slot.uid,
        library: slot.library,
        extra: slot.extra,
        sourceId: s.physicalId,
        sourceIsCapture: s.kind === 'input'
      })
      setOpenPanels((cur) => new Set(cur).add(`${s.id}:${slot.uid}`))
    } catch (e) {
      flash(t('app.flashPanelError', { error: (e as Error).message }))
    }
  }

  const applyPreset = async (s: Strip, name: string): Promise<void> => {
    const p = await window.studio.loadPreset(name)
    if (p) patchStrip(s.id, { slots: p.slots, volumeDb: p.volumeDb, preset: name })
  }

  const deletePreset = async (name: string): Promise<void> => {
    setConfirmPreset('')
    await window.studio.deletePreset(name)
    setPresets(await window.studio.presets())
    setState((cur) => (cur ? { ...cur, strips: cur.strips.map((x) => (x.preset === name ? { ...x, preset: '' } : x)) } : cur))
  }

  const savePreset = async (name: string): Promise<void> => {
    if (!selected) return
    if (await window.studio.savePreset(name, selected)) {
      patchStrip(selected.id, { preset: name.trim() })
      setPresets(await window.studio.presets())
      flash(t('app.flashPresetSaved', { name: name.trim() }))
    }
  }

  if (!state) return <div className="loading">{t('app.loading')}</div>

  const virtualHint =
    hint ||
    (selected?.physicalId
      ? devices.length > 0 && !devices.some((d) => d.id === selected.physicalId)
        ? t('app.hintNotConnected', { name: selected.physicalName })
        : t(selected.kind === 'input' ? 'app.hintAppliedInput' : 'app.hintAppliedOutput', { name: selected.physicalName })
      : t('app.hintChooseDevice'))

  return (
    <div className="app">
      <div className="main">
        <section className="fl-left">
          <div className="fl-topbar">
            <button className="fl-appicon" title={t('app.title')} />
            <button className="fl-savepreset" title={t('common.settings')} onClick={() => setSettingsOpen(true)}>
              {t('app.settingsButton')}
            </button>
            <button className="fl-savepreset danger" disabled={!selected} title={t('app.deleteStripTitle')} onClick={() => selected && (confirmDelete === selected.id ? (setConfirmDelete(''), void deleteStrip(selected.id)) : setConfirmDelete(selected.id))}>
              {selected && confirmDelete === selected.id ? t('app.deleteStripConfirm') : t('app.deleteStrip')}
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
            <button className="fl-plus-side" onClick={addStrip} title={t('app.addStripTitle')}>
              +
            </button>
          </div>
        </section>

        <FlRightPanel
          strip={selected}
          devices={devices}
          hint={virtualHint}
          openPanels={openPanels}
          applying={applying}
          onApply={() => selected && void applyToApo(selected)}
          onChooseDevice={(d) => selected && void chooseDevice(selected, d)}
          onSlotChange={(i, slot: Slot) => {
            if (!selected) return
            const old = selected.slots[i]
            // the plug-in of this slot is gone (another effect was chosen): close its window
            if (old.type === 'vst' && (slot.type !== 'vst' || slot.uid !== old.uid)) void window.studio.closePanel(selected.id, old.uid)
            patchStrip(selected.id, (s) => ({ slots: s.slots.map((x, k) => (k === i ? slot : x)) }))
          }}
          presetBar={
            <div className="fl-presetrow">
              <div className="fl-select preset grow">
                <select
                  disabled={!selected}
                  value={selected?.preset ?? ''}
                  title={t('app.presetTitle')}
                  onChange={(e) => selected && e.target.value && void applyPreset(selected, e.target.value)}
                >
                  <option value="">{presets.length ? t('app.presetNone') : t('app.presetNoPresets')}</option>
                  {presets.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </div>
              <button className="fl-savepreset" disabled={!selected} title={t('app.savePresetTitle')} onClick={() => selected && setSaveName(selected.preset || '')}>
                {t('common.save')}
              </button>
              <button
                className="fl-savepreset danger"
                disabled={!selected?.preset}
                title={t('app.removePresetTitle')}
                onClick={() => selected?.preset && (confirmPreset === selected.preset ? void deletePreset(selected.preset) : setConfirmPreset(selected.preset))}
              >
                {selected?.preset && confirmPreset === selected.preset ? t('app.deleteStripConfirm') : t('app.remove')}
              </button>
            </div>
          }
          onAddSlot={() => selected && patchStrip(selected.id, (s) => ({ slots: [...s.slots, emptySlot()] }))}
          onRemoveSlot={(i) => selected && patchStrip(selected.id, (s) => ({ slots: s.slots.filter((_, k) => k !== i) }))}
          onSwapSlots={(a, b) => selected && patchStrip(selected.id, (s) => ({ slots: swapSlots(s.slots, a, b) }))}
          plugins={plugins}
          onRescanPlugins={async () => setPlugins(await window.studio.plugins(true))}
          asioDrivers={asioDrivers}
          onListenVolume={(db) => {
            if (!selected) return
            patchStrip(selected.id, { listenVolumeDb: db })
            void window.studio.listenVolume(selected.id, db)
          }}
          onChooseListen={(d, asio) => selected && void chooseListen(selected, d, asio)}
          onPatch={(patch) => selected && patchStrip(selected.id, patch)}
          onOpenPanel={(i) => selected && void openPanel(selected, i)}
        />
      </div>

      <footer className="statusbar">
        <span className="msg">{message || t('app.statusDefault')}</span>
        {settingsOpen && (
          <Settings
            autoApply={state.autoApplyOnStart !== false}
            onAutoApply={(on) => setState((cur) => (cur ? { ...cur, autoApplyOnStart: on } : cur))}
            onClose={() => setSettingsOpen(false)}
          />
        )}
        <label className="autoapply" title={t('app.autoApplyTitle')}>
          <input
            type="checkbox"
            checked={state.autoApplyOnStart !== false}
            onChange={(e) => setState((cur) => (cur ? { ...cur, autoApplyOnStart: e.target.checked } : cur))}
          />
          {t('app.autoApply')}
        </label>
        <span className={`chip${status?.message ? ' warn' : ''}`}>{status ? (status.engine === 'mock' ? t('app.demoEngine') : status.message) : ''}</span>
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
            <div>{t('app.modalSaveTitle')}</div>
            <input autoFocus value={saveName} placeholder={t('app.modalPresetName')} onChange={(e) => setSaveName(e.target.value)} />
            <div className="dialog-buttons">
              <button type="button" className="btn" onClick={() => setSaveName(null)}>
                {t('common.cancel')}
              </button>
              <button type="submit" className="btn primary">
                {t('common.save')}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}
