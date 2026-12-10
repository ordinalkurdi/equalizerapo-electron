import { applyTheme, loadTheme } from './components/Settings'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import './styles.css'

createRoot(document.getElementById('root')!).render(<App />)

applyTheme(loadTheme())
