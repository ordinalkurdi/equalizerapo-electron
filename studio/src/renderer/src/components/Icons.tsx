import type { ReactElement } from 'react'

const base = { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' } as const

export type IconName = 'swap' | 'phase' | 'mono' | 'clock' | 'window' | 'speaker' | 'out' | 'min' | 'max' | 'close' | 'caret' | 'plug'

export function Icon({ name, size = 14 }: { name: IconName; size?: number }): ReactElement {
  const p = { ...base, width: size, height: size }
  switch (name) {
    case 'swap':
      return (
        <svg {...p}>
          <path d="M2 5.5h10M9 2.5l3 3-3 3M14 10.5H4M7 7.5l-3 3 3 3" />
        </svg>
      )
    case 'phase':
      return (
        <svg {...p}>
          <circle cx="8" cy="8" r="5" />
          <path d="M4.5 11.5l7-7" />
        </svg>
      )
    case 'mono':
      return (
        <svg {...p}>
          <circle cx="6" cy="8" r="3.8" />
          <circle cx="10" cy="8" r="3.8" />
        </svg>
      )
    case 'clock':
      return (
        <svg {...p}>
          <circle cx="8" cy="8" r="5.8" />
          <path d="M8 4.5V8l2.6 1.6" />
        </svg>
      )
    case 'window':
      return (
        <svg {...p}>
          <rect x="2" y="3" width="12" height="10" rx="1" />
          <path d="M2 6h12" />
        </svg>
      )
    case 'speaker':
      return (
        <svg {...p}>
          <path d="M3 6h2.5L9 3v10L5.5 10H3zM11.5 5.5a3.5 3.5 0 010 5" />
        </svg>
      )
    case 'out':
      return (
        <svg {...p}>
          <path d="M2.5 8h7M7 5l3 3-3 3M11.5 3h2v10h-2" />
        </svg>
      )
    case 'plug':
      return (
        <svg {...p}>
          <path d="M6 2v3M10 2v3M4.5 5h7v3a3.5 3.5 0 01-7 0zM8 11.5V14" />
        </svg>
      )
    case 'min':
      return (
        <svg {...p}>
          <path d="M3 12h10" />
        </svg>
      )
    case 'max':
      return (
        <svg {...p}>
          <rect x="3" y="3" width="10" height="10" />
        </svg>
      )
    case 'close':
      return (
        <svg {...p}>
          <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" />
        </svg>
      )
    case 'caret':
      return (
        <svg {...p}>
          <path d="M6 4l4 4-4 4" />
        </svg>
      )
  }
}
