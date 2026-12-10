import type { ReactElement } from 'react'
import { useEffect, useState } from 'react'

export type Theme = 'modern' | 'classic'

export const loadTheme = (): Theme => (localStorage.getItem('theme') === 'classic' ? 'classic' : 'modern')

export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme
  localStorage.setItem('theme', theme)
}

interface Props {
  autoApply: boolean
  onAutoApply: (on: boolean) => void
  onClose: () => void
}

export function Settings({ autoApply, onAutoApply, onClose }: Props): ReactElement {
  const [theme, setTheme] = useState<Theme>(loadTheme)
  const [autoStart, setAutoStart] = useState(false)
  useEffect(() => {
    void window.studio.getAutoStart().then(setAutoStart)
  }, [])
  return (
    <div className="settings-back" onClick={onClose}>
      <div className="settings" onClick={(e) => e.stopPropagation()}>
        <h3>Settings</h3>
        <label>
          Theme
          <select
            value={theme}
            onChange={(e) => {
              const next = e.target.value as Theme
              setTheme(next)
              applyTheme(next)
            }}
          >
            <option value="modern">Modern</option>
            <option value="classic">Classic</option>
          </select>
        </label>
        <label>
          Start with Windows
          <input type="checkbox" checked={autoStart} onChange={(e) => void window.studio.setAutoStart(e.target.checked).then(setAutoStart)} />
        </label>
        <label>
          Apply effects when the app starts
          <input type="checkbox" checked={autoApply} onChange={(e) => onAutoApply(e.target.checked)} />
        </label>
        <button onClick={() => void window.studio.openDataFolder()}>Open settings folder</button>
        <button onClick={onClose}>Close</button>
      </div>
    </div>
  )
}
