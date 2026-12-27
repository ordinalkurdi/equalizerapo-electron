import { describe, expect, it } from 'vitest'
import {
  DEFAULT_LANGUAGE,
  LANGUAGES,
  dictionaries,
  detectLanguage,
  isLanguage,
  translate,
  translator,
  type TranslationKey
} from '../src/shared/i18n'

const englishKeys = Object.keys(dictionaries.en).sort() as TranslationKey[]
const placeholders = (text: string): string[] => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()

describe('i18n dictionaries', () => {
  it('includes every requested language', () => {
    const codes = LANGUAGES.map((l) => l.code)
    for (const code of ['en', 'ru', 'ja', 'zh-CN', 'es', 'fr', 'it']) expect(codes).toContain(code)
  })

  it('every language has exactly the English keys and no empty translations', () => {
    for (const { code } of LANGUAGES) {
      const dict = dictionaries[code]
      expect(Object.keys(dict).sort(), code).toEqual(englishKeys)
      for (const key of englishKeys) expect(dict[key].trim(), `${code}:${key}`).not.toBe('')
    }
  })

  it('every translation keeps the placeholders of the English text', () => {
    for (const key of englishKeys) {
      const expected = placeholders(dictionaries.en[key])
      for (const { code } of LANGUAGES) {
        expect(placeholders(dictionaries[code][key]), `${code}:${key}`).toEqual(expected)
      }
    }
  })
})

describe('i18n runtime', () => {
  it('validates and detects languages', () => {
    expect(isLanguage('ru')).toBe(true)
    expect(isLanguage('de')).toBe(true)
    expect(isLanguage('xx')).toBe(false)
    expect(isLanguage(null)).toBe(false)

    expect(detectLanguage('ru-RU')).toBe('ru')
    expect(detectLanguage('ja_JP')).toBe('ja')
    expect(detectLanguage('zh-Hans-CN')).toBe('zh-CN')
    expect(detectLanguage('zh-SG')).toBe('zh-CN')
    expect(detectLanguage('es-MX')).toBe('es')
    expect(detectLanguage('fr-CA')).toBe('fr')
    expect(detectLanguage('it-IT')).toBe('it')
    expect(detectLanguage('de-AT')).toBe('de')
    expect(detectLanguage('pt')).toBe('pt-BR')
    expect(detectLanguage('pt-BR')).toBe('pt-BR')
    expect(detectLanguage('unknown')).toBe(DEFAULT_LANGUAGE)
    expect(detectLanguage(null)).toBe(DEFAULT_LANGUAGE)
  })

  it('interpolates parameters and falls back to English', () => {
    expect(translate('en', 'app.insertName', { n: 3 })).toBe('Insert 3')
    expect(translate('ru', 'app.insertName', { n: 3 })).toBe('Канал 3')
    expect(translate('en', 'slot.bands', { count: 2 })).toBe('2 bands')
    expect(translate('en', 'graph.nodeTitle', { type: 'Peak', freq: 1000, gain: 2, q: 1.5 })).toContain('1000 Hz')
    expect(translate('en', 'graph.nodeTitle', { type: 'Peak', freq: 1000, gain: 2, q: 1.5 })).toContain('Drag to move')
    expect(translate('en', 'app.insertName', {})).toBe('Insert {n}')
  })

  it('binds a translator to one language', () => {
    const t = translator('fr')
    expect(t('common.settings')).toBe('Paramètres')
    expect(t('slot.bands', { count: 4 })).toBe('4 bandes')
  })
})
