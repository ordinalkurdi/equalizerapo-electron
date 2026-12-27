import { useSyncExternalStore } from 'react'
import {
  DEFAULT_LANGUAGE,
  detectLanguage,
  isLanguage,
  translate,
  type Language,
  type TranslationKey,
  type TranslationParams
} from '../../shared/i18n'

const STORAGE_KEY = 'language'

function initialLanguage(): Language {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (isLanguage(saved)) return saved
  } catch {
    // storage can be unavailable in a sandboxed page
  }
  if (typeof navigator !== 'undefined') {
    for (const tag of navigator.languages ?? [navigator.language]) {
      const detected = detectLanguage(tag)
      if (detected !== DEFAULT_LANGUAGE) return detected
    }
  }
  return DEFAULT_LANGUAGE
}

let current: Language = initialLanguage()
const listeners = new Set<() => void>()

function applyDocument(language: Language): void {
  if (typeof document !== 'undefined') document.documentElement.lang = language
}

function notifyMain(language: Language): void {
  if (typeof window !== 'undefined' && window.studio?.setLanguage) void window.studio.setLanguage(language).catch(() => {})
}

export function getLanguage(): Language {
  return current
}

export function setLanguage(language: Language): void {
  if (!isLanguage(language) || language === current) return
  current = language
  try {
    localStorage.setItem(STORAGE_KEY, language)
  } catch {
    // ignore storage errors: the choice still applies for this session
  }
  applyDocument(language)
  notifyMain(language)
  listeners.forEach((l) => l())
}

/** Applies the stored / detected language to the document and tells the main process (persists the choice). */
export function initI18n(): void {
  applyDocument(current)
  notifyMain(current)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export interface I18n {
  language: Language
  t: (key: TranslationKey, params?: TranslationParams) => string
}

/** Reactive translator: components re-render when the language changes in Settings. */
export function useT(): I18n {
  const language = useSyncExternalStore(subscribe, getLanguage, getLanguage)
  return { language, t: (key, params) => translate(language, key, params) }
}
