import type { ReactElement } from 'react'
import { useRef } from 'react'

interface Props {
  value: number
  min?: number
  max?: number
  onChange: (v: number) => void
  def?: number
  title?: string
  small?: boolean
}

/** Vertical fader. Drag, mouse wheel, double-click = default. */
export function Fader({ value, min = -60, max = 12, onChange, def = 0, title, small }: Props): ReactElement {
  const ref = useRef<HTMLDivElement>(null)
  const frac = (value - min) / (max - min)

  const fromPointer = (clientY: number): number => {
    const r = ref.current!.getBoundingClientRect()
    const f = 1 - Math.min(1, Math.max(0, (clientY - r.top) / r.height))
    return Math.round((min + f * (max - min)) * 10) / 10
  }

  return (
    <div
      className={`fader${small ? ' small' : ''}`}
      ref={ref}
      onPointerDown={(e) => {
        e.stopPropagation()
        e.currentTarget.setPointerCapture(e.pointerId)
        onChange(fromPointer(e.clientY))
      }}
      onPointerMove={(e) => e.buttons & 1 && onChange(fromPointer(e.clientY))}
      onDoubleClick={() => onChange(def)}
      onWheel={(e) => onChange(Math.min(max, Math.max(min, Math.round((value - Math.sign(e.deltaY) * (max - min) * 0.01) * 10) / 10)))}
      title={title}
    >
      <div className="fader-groove">
        <div className="fader-fill" style={{ height: `${frac * 100}%` }} />
      </div>
      <div className="fader-handle" style={{ bottom: `calc(${frac * 100}% - ${small ? 7 : 10}px)` }} />
    </div>
  )
}
