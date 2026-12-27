import type { ReactElement } from 'react'
import { useMemo, useRef, useState } from 'react'
import type { Band } from '../../../shared/types'
import { filterHasGain } from '../../../shared/effects'
import { graphicResponse, logSpace, peqResponse } from '../../../shared/dsp'
import { useT } from '../i18n'

const W = 388
const H = 170
const PAD_L = 26
const PAD_R = 8
const PAD_T = 8
const PAD_B = 16
const F_MIN = 20
const F_MAX = 20000
const DB = 15 // axis is +-DB

const xOf = (f: number): number => PAD_L + (Math.log(f / F_MIN) / Math.log(F_MAX / F_MIN)) * (W - PAD_L - PAD_R)
const fOf = (x: number): number => F_MIN * Math.pow(F_MAX / F_MIN, (x - PAD_L) / (W - PAD_L - PAD_R))
const yOf = (db: number): number => PAD_T + (1 - (db + DB) / (2 * DB)) * (H - PAD_T - PAD_B)
const dbOf = (y: number): number => (1 - (y - PAD_T) / (H - PAD_T - PAD_B)) * 2 * DB - DB

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))
const FREQS = logSpace(F_MIN, F_MAX, 220)
const GRID_F = [50, 100, 200, 500, 1000, 2000, 5000, 10000]
const GRID_DB = [-12, -6, 0, 6, 12]
const fLabel = (f: number): string => (f >= 1000 ? `${f / 1000}k` : `${f}`)

function Grid(): ReactElement {
  return (
    <>
      {GRID_DB.map((d) => (
        <g key={d}>
          <line x1={PAD_L} x2={W - PAD_R} y1={yOf(d)} y2={yOf(d)} className={d === 0 ? 'grid0' : 'grid'} />
          <text x={PAD_L - 4} y={yOf(d) + 3} className="axis" textAnchor="end">
            {d}
          </text>
        </g>
      ))}
      {GRID_F.map((f) => (
        <g key={f}>
          <line x1={xOf(f)} x2={xOf(f)} y1={PAD_T} y2={H - PAD_B} className="grid" />
          <text x={xOf(f)} y={H - 3} className="axis" textAnchor="middle">
            {fLabel(f)}
          </text>
        </g>
      ))}
    </>
  )
}

const curvePath = (db: number[]): string =>
  db.map((v, i) => `${i === 0 ? 'M' : 'L'}${xOf(FREQS[i]).toFixed(1)},${yOf(clamp(v, -DB, DB)).toFixed(1)}`).join(' ')

/** Parametric EQ: response curve with draggable band nodes (drag = frequency / gain, wheel = Q) */
export function PeqGraph(props: {
  bands: Band[]
  selected: number
  onSelect: (i: number) => void
  onChange: (i: number, patch: Partial<Band>) => void
}): ReactElement {
  const { t } = useT()
  const { bands } = props
  const svg = useRef<SVGSVGElement>(null)
  const [drag, setDrag] = useState<number | null>(null)
  const curve = useMemo(() => peqResponse(bands, FREQS), [bands])

  const pos = (e: React.PointerEvent): { x: number; y: number } => {
    const r = svg.current!.getBoundingClientRect()
    return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H }
  }

  return (
    <svg
      ref={svg}
      className="eqgraph"
      viewBox={`0 0 ${W} ${H}`}
      onPointerMove={(e) => {
        if (drag === null) return
        const { x, y } = pos(e)
        const b = bands[drag]
        props.onChange(drag, {
          freq: Math.round(clamp(fOf(clamp(x, PAD_L, W - PAD_R)), F_MIN, F_MAX)),
          ...(filterHasGain(b.type) ? { gain: Math.round(clamp(dbOf(y), -DB, DB) * 2) / 2 } : {})
        })
      }}
      onPointerUp={() => setDrag(null)}
      onPointerLeave={() => setDrag(null)}
    >
      <Grid />
      <path d={curvePath(curve)} className="curve" />
      {bands.map((b, i) =>
        b.on ? (
          <circle
            key={i}
            cx={xOf(b.freq)}
            cy={yOf(filterHasGain(b.type) ? clamp(b.gain, -DB, DB) : 0)}
            r={props.selected === i ? 7 : 5.5}
            className={`node${props.selected === i ? ' sel' : ''}`}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId)
              props.onSelect(i)
              setDrag(i)
            }}
            onWheel={(e) => props.onChange(i, { q: Math.round(clamp(b.q * (e.deltaY < 0 ? 1.1 : 1 / 1.1), 0.1, 30) * 100) / 100 })}
          >
            <title>
              {t('graph.nodeTitle', {
                type: t(`filter.${b.type}`),
                freq: b.freq,
                gain: b.gain,
                q: b.q
              })}
            </title>
          </circle>
        ) : null
      )}
    </svg>
  )
}

/** Graphic EQ: 31 bars, drag across them */
export function GraphicGraph(props: { freqs: number[]; gains: number[]; onChange: (gains: number[]) => void }): ReactElement {
  const svg = useRef<SVGSVGElement>(null)
  const { freqs, gains } = props
  const n = freqs.length
  const innerW = W - PAD_L - PAD_R
  const bw = innerW / n
  const curve = useMemo(() => graphicResponse(gains, FREQS), [gains])
  // pointer events can arrive faster than React re-renders: always work on the newest values
  const latest = useRef(gains)
  latest.current = gains

  const apply = (e: React.PointerEvent): void => {
    const r = svg.current!.getBoundingClientRect()
    const x = ((e.clientX - r.left) / r.width) * W
    const y = ((e.clientY - r.top) / r.height) * H
    const i = clamp(Math.floor((x - PAD_L) / bw), 0, n - 1)
    const g = Math.round(clamp(dbOf(y), -DB, DB) * 2) / 2
    if (latest.current[i] !== g) {
      latest.current = latest.current.map((v, k) => (k === i ? g : v))
      props.onChange(latest.current)
    }
  }

  return (
    <svg
      ref={svg}
      className="eqgraph"
      viewBox={`0 0 ${W} ${H}`}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId)
        apply(e)
      }}
      onPointerMove={(e) => e.buttons & 1 && apply(e)}
    >
      {GRID_DB.map((d) => (
        <g key={d}>
          <line x1={PAD_L} x2={W - PAD_R} y1={yOf(d)} y2={yOf(d)} className={d === 0 ? 'grid0' : 'grid'} />
          <text x={PAD_L - 4} y={yOf(d) + 3} className="axis" textAnchor="end">
            {d}
          </text>
        </g>
      ))}
      {freqs.map((f, i) => {
        const y0 = yOf(0)
        const y1 = yOf(gains[i] ?? 0)
        return <rect key={f} x={PAD_L + i * bw + 1} width={bw - 2} y={Math.min(y0, y1)} height={Math.max(1, Math.abs(y1 - y0))} className="bar" />
      })}
      {freqs.map((f, i) =>
        [20, 100, 1000, 10000].includes(f) ? (
          <text key={f} x={PAD_L + i * bw + bw / 2} y={H - 3} className="axis" textAnchor="middle">
            {fLabel(f)}
          </text>
        ) : null
      )}
      <path d={curvePath(curve)} className="curve thin" />
    </svg>
  )
}
