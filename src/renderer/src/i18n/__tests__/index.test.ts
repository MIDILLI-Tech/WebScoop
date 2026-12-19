import { describe, expect, it } from 'vitest'
import {
  DEFAULT_LOCALE,
  i18n,
  isSupportedLocale,
  localeLabel,
  supportedLocales
} from '../index'

describe('i18n locale discovery', () => {
  it('loads every JSON file in the i18n folder as a locale', () => {
    expect(supportedLocales).toEqual(
      expect.arrayContaining(['de', 'en', 'es', 'fr', 'pt', 'ru', 'tr', 'zh'])
    )
    expect(supportedLocales[0]).toBe(DEFAULT_LOCALE)
  })

  it('registers messages for each discovered locale', () => {
    for (const locale of supportedLocales) {
      expect(i18n.global.availableLocales).toContain(locale)
      expect(Object.keys(i18n.global.getLocaleMessage(locale)).length).toBeGreaterThan(0)
    }
  })

  it('accepts only locales with a translation file', () => {
    expect(isSupportedLocale('en')).toBe(true)
    expect(isSupportedLocale('de')).toBe(true)
    expect(isSupportedLocale('xx')).toBe(false)
    expect(isSupportedLocale('toString')).toBe(false)
  })

  it('returns native language names and falls back to the code', () => {
    expect(localeLabel('de')).toBe('Deutsch')
    expect(localeLabel('en')).toBe('English')
    expect(localeLabel('es')).toBe('Español')
    expect(localeLabel('fr')).toBe('Français')
    expect(localeLabel('pt')).toBe('Português')
    expect(localeLabel('ru')).toBe('Русский')
    expect(localeLabel('tr')).toBe('Türkçe')
    expect(localeLabel('zh')).toBe('中文')
    expect(localeLabel('x')).toBe('X')
  })
})
