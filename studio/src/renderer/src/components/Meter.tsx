import type { ReactElement } from 'react'
import { useSyncExternalStore } from 'react'
import { getLevel, subscribeLevel } from '../levelStore'

/** thin vertical peak meter */
export function Meter({ id }: { id: string }): ReactElement {
  const level = useSyncExternalStore(
    (cb) => subscribeLevel(id, cb),
    () => getLevel(id)
  )
  return (
    <div className="meter" title={`${(level * 100).toFixed(0)} %`}>
      <div className="meter-cover" style={{ height: `${(1 - Math.min(1, level)) * 100}%` }} />
    </div>
  )
}
