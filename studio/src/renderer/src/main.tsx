import { applyTheme, loadTheme } from './components/Settings'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { initI18n } from './i18n'
import './styles.css'

createRoot(document.getElementById('root')!).render(<App />)

applyTheme(loadTheme())
initI18n()
