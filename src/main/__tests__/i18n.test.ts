import { describe, expect, it } from 'vitest'
import { detectLocale, mainT } from '../i18n'

describe('main process localization', () => {
  it('reads tray and notification strings from locale JSON files', () => {
    expect(mainT('en', 'tray.show')).toBe('Show WebScoop')
    expect(mainT('tr', 'tray.quit')).toBe('Çıkış')
    expect(mainT('de', 'tray.quit')).toBe('Beenden')
  })

  it('interpolates placeholders', () => {
    expect(mainT('en', 'notifications.downloadComplete', { project: 'Docs' })).toBe(
      'Download completed: Docs'
    )
    expect(mainT('de', 'notifications.downloadComplete', { project: 'Docs' })).toBe(
      'Download abgeschlossen: Docs'
    )
  })

  it('starts in the first system language that is translated', () => {
    expect(detectLocale(['tr-TR', 'en-US'])).toBe('tr') // Windows, macOS
    expect(detectLocale(['zh-Hans-CN'])).toBe('zh')
    expect(detectLocale(['pt_BR.UTF-8'])).toBe('pt') // Linux
    expect(detectLocale(['nl-NL', 'de-DE'])).toBe('de')
    expect(detectLocale(['C'])).toBe('en')
    expect(detectLocale([])).toBe('en')
  })

  it('falls back to English for unknown locales and keeps unknown keys', () => {
    expect(mainT('xx', 'tray.quit')).toBe('Quit')
    expect(mainT('en', 'missing.key')).toBe('missing.key')
  })
})
