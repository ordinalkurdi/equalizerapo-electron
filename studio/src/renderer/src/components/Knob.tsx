import type { ReactElement } from 'react'
import { useRef } from 'react'

interface Props {
  value: number
  min: number
  max: number
  onChange: (v: number) => void
  size?: number
  def?: number // double-click resets to this
  title?: string
  bipolar?: boolean // pointer starts in the middle
}

/** Round knob: drag up/down, mouse wheel, double-click = default. Pointer sweeps -135..+135 degrees. */
export function Knob({ value, min, max, onChange, size = 28, def, title, bipolar }: Props): ReactElement {
  const drag = useRef<{ y: number; v: number } | null>(null)
  const frac = (value - min) / (max - min)
  const angle = -135 + frac * 270
  const clamp = (v: number): number => Math.min(max, Math.max(min, v))

  return (
    <div
      className={`knob${bipolar ? ' bipolar' : ''}`}
      style={{ width: size, height: size }}
      title={title}
      onPointerDown={(e) => {
        e.stopPropagation()
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { y: e.clientY, v: value }
      }}
      onPointerMove={(e) => {
        if (!drag.current) return
        onChange(clamp(drag.current.v + ((drag.current.y - e.clientY) / 140) * (max - min)))
      }}
      onPointerUp={() => (drag.current = null)}
      onDoubleClick={() => def !== undefined && onChange(def)}
      onWheel={(e) => onChange(clamp(value - Math.sign(e.deltaY) * (max - min) * 0.02))}
    >
      <div className="knob-pointer" style={{ transform: `rotate(${angle}deg)` }} />
    </div>
  )
}
