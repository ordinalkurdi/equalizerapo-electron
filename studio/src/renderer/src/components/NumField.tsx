import type { ReactElement } from 'react'
import { useEffect, useState } from 'react'

interface Props {
  value: number
  onChange: (v: number) => void
  min?: number
  max?: number
  step?: number
  digits?: number
  className?: string
  disabled?: boolean
  title?: string
}

/** Number input that lets you type freely and commits on Enter / blur (clamped). */
export function NumField({ value, onChange, min = -Infinity, max = Infinity, digits = 1, className, disabled, title }: Props): ReactElement {
  const fmt = (v: number): string => String(Math.round(v * 10 ** digits) / 10 ** digits)
  const [text, setText] = useState(fmt(value))
  useEffect(() => setText(fmt(value)), [value]) // eslint-disable-line react-hooks/exhaustive-deps

  const commit = (): void => {
    const v = parseFloat(text.replace(',', '.'))
    if (Number.isFinite(v)) onChange(Math.min(max, Math.max(min, v)))
    else setText(fmt(value))
  }
  return (
    <input
      className={`num ${className ?? ''}`}
      value={text}
      disabled={disabled}
      title={title}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  )
}
