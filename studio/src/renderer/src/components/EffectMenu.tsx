import type { ReactElement } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { EffectType } from '../../../shared/types'
import { EFFECTS } from '../../../shared/effects'
import { filterPlugins, type VstPlugin } from '../../../shared/plugins'

interface Props {
  /** where the menu opens (viewport coordinates, top-left corner) */
  anchor: { x: number; y: number }
  current: EffectType | null
  currentLibrary: string
  plugins: VstPlugin[]
  onPickEffect: (t: EffectType | null) => void
  onPickPlugin: (p: VstPlugin) => void
  onBrowse: () => void
  onRescan: () => Promise<void>
  onClose: () => void
}

const WIDTH = 300
const HEIGHT = 440

/** Picker like in a DAW: search box, the built-in effects, then every installed VST plug-in */
export function EffectMenu(props: Props): ReactElement {
  const ref = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [scanning, setScanning] = useState(false)
  const { onClose } = props

  useEffect(() => {
    const away = (e: PointerEvent): void => {
      if (!ref.current?.contains(e.target as Node)) onClose()
    }
    window.addEventListener('pointerdown', away, true)
    return () => window.removeEventListener('pointerdown', away, true)
  }, [onClose])

  const effects = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    return EFFECTS.filter((e) => words.every((w) => e.label.toLowerCase().includes(w)))
  }, [query])
  const plugins = useMemo(() => filterPlugins(props.plugins, query), [props.plugins, query])

  const left = Math.max(8, Math.min(props.anchor.x, window.innerWidth - WIDTH - 8))
  const top = Math.max(8, Math.min(props.anchor.y, window.innerHeight - HEIGHT - 8))

  return (
    <div className="menu picker" ref={ref} style={{ left, top, width: WIDTH, maxHeight: HEIGHT }}>
      <input
        className="menu-search"
        autoFocus
        value={query}
        placeholder="Search effects and plug-ins..."
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose()
          if (e.key === 'Enter') {
            if (effects[0]) props.onPickEffect(effects[0].type)
            else if (plugins[0]) props.onPickPlugin(plugins[0])
          }
        }}
      />
      <div className="menu-list">
        {effects.length > 0 && <div className="menu-head">Effects</div>}
        {effects.map((e) => (
          <div key={e.type} className={`menu-item${props.current === e.type ? ' current' : ''}`} onClick={() => props.onPickEffect(e.type)}>
            {e.label}
          </div>
        ))}

        <div className="menu-head">
          <span>Installed plug-ins ({plugins.length})</span>
          <button
            className="menu-link"
            disabled={scanning}
            onClick={async () => {
              setScanning(true)
              await props.onRescan()
              setScanning(false)
            }}
          >
            {scanning ? 'Scanning...' : 'Rescan'}
          </button>
        </div>
        {plugins.map((p) => (
          <div
            key={p.path}
            className={`menu-item plugin${props.current === 'vst' && props.currentLibrary === p.path ? ' current' : ''}`}
            title={p.path}
            onClick={() => props.onPickPlugin(p)}
          >
            <span className={`fmt ${p.format === 'VST3' ? 'v3' : 'v2'}`}>{p.format}</span>
            <span className="plugin-name">{p.name}</span>
            {p.folder && <span className="plugin-folder">{p.folder}</span>}
          </div>
        ))}
        {plugins.length === 0 && (
          <div className="menu-empty">
            {props.plugins.length === 0 ? 'No plug-ins found in the standard VST folders.' : 'No plug-in matches.'}
          </div>
        )}
      </div>
      <div className="menu-sep" />
      <div className="menu-item" onClick={props.onBrowse}>
        Browse for a plug-in file...
      </div>
      <div className={`menu-item${props.current === null ? ' current' : ''}`} onClick={() => props.onPickEffect(null)}>
        (empty slot)
      </div>
    </div>
  )
}
