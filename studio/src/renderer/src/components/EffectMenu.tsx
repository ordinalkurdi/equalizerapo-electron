import type { ReactElement } from 'react'
import { useEffect, useRef } from 'react'
import type { EffectType } from '../../../shared/types'
import { EFFECTS } from '../../../shared/effects'

/** Popup list of effects (click on a slot name) */
export function EffectMenu(props: { current: EffectType | null; onPick: (t: EffectType | null) => void; onClose: () => void }): ReactElement {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const away = (e: PointerEvent): void => {
      if (!ref.current?.contains(e.target as Node)) props.onClose()
    }
    window.addEventListener('pointerdown', away, true)
    return () => window.removeEventListener('pointerdown', away, true)
  }, [props])

  return (
    <div className="menu" ref={ref}>
      {EFFECTS.map((e) => (
        <div key={e.type} className={`menu-item${props.current === e.type ? ' current' : ''}`} onClick={() => props.onPick(e.type)}>
          {e.label}
        </div>
      ))}
      <div className="menu-sep" />
      <div className={`menu-item${props.current === null ? ' current' : ''}`} onClick={() => props.onPick(null)}>
        (empty)
      </div>
    </div>
  )
}
