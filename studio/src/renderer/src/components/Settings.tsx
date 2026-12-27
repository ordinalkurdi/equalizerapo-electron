import type { ReactElement } from 'react'
import { useEffect, useState } from 'react'
import { LANGUAGES, type Language } from '../../../shared/i18n'
import { setLanguage, useT } from '../i18n'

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
  const { language, t } = useT()
  const [theme, setTheme] = useState<Theme>(loadTheme)
  const [autoStart, setAutoStart] = useState(false)
  useEffect(() => {
    void window.studio.getAutoStart().then(setAutoStart)
  }, [])
  return (
    <div className="settings-back" onClick={onClose}>
      <div className="settings" onClick={(e) => e.stopPropagation()}>
        <h3>{t('common.settings')}</h3>
        <label>
          {t('settings.language')}
          <select value={language} onChange={(e) => setLanguage(e.target.value as Language)}>
            {LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('settings.theme')}
          <select
            value={theme}
            onChange={(e) => {
              const next = e.target.value as Theme
              setTheme(next)
              applyTheme(next)
            }}
          >
            <option value="modern">{t('settings.themeModern')}</option>
            <option value="classic">{t('settings.themeClassic')}</option>
          </select>
        </label>
        <label>
          {t('settings.startWithWindows')}
          <input type="checkbox" checked={autoStart} onChange={(e) => void window.studio.setAutoStart(e.target.checked).then(setAutoStart)} />
        </label>
        <label>
          {t('settings.applyOnStart')}
          <input type="checkbox" checked={autoApply} onChange={(e) => onAutoApply(e.target.checked)} />
        </label>
        <button onClick={() => void window.studio.openDataFolder()}>{t('settings.openFolder')}</button>
        <button onClick={onClose}>{t('common.close')}</button>
      </div>
    </div>
  )
}
