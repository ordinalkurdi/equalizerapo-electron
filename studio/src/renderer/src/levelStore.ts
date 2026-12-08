// Meter levels arrive ~20x per second. They live outside React state so that only the meters re-render.
const levels = new Map<string, number>()
const listeners = new Map<string, Set<() => void>>()

export function setLevels(next: Record<string, number>): void {
  for (const id of new Set([...levels.keys(), ...Object.keys(next)])) {
    const v = next[id] ?? 0
    // fast attack, slow decay
    const shown = Math.max(v, (levels.get(id) ?? 0) * 0.85)
    levels.set(id, shown < 0.002 ? 0 : shown)
    listeners.get(id)?.forEach((l) => l())
  }
}

export function subscribeLevel(id: string, cb: () => void): () => void {
  if (!listeners.has(id)) listeners.set(id, new Set())
  listeners.get(id)!.add(cb)
  return () => listeners.get(id)?.delete(cb)
}

export const getLevel = (id: string): number => levels.get(id) ?? 0
