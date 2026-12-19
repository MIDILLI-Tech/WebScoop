import { createI18n } from 'vue-i18n'

export const DEFAULT_LOCALE = 'en'

type MessageTree = { [key: string]: string | MessageTree }

// Every JSON file in this folder becomes a locale. The file name is the
// locale code (de.json → de, es.json → es), so adding a translation needs
// no code change.
const localeModules = import.meta.glob<MessageTree>('./*.json', {
  eager: true,
  import: 'default'
})

function localeFromPath(path: string): string {
  return path.replace(/^\.\//, '').replace(/\.json$/i, '')
}

const messages: Record<string, MessageTree> = {}
for (const [path, localeMessages] of Object.entries(localeModules)) {
  messages[localeFromPath(path)] = localeMessages
}

export const supportedLocales = Object.keys(messages).sort((a, b) => {
  if (a === DEFAULT_LOCALE) return -1
  if (b === DEFAULT_LOCALE) return 1
  return a.localeCompare(b)
})

export function isSupportedLocale(lang: string): boolean {
  return Object.prototype.hasOwnProperty.call(messages, lang)
}

export function localeLabel(code: string): string {
  try {
    const name = new Intl.DisplayNames([code], { type: 'language' }).of(code)
    if (name) return name.charAt(0).toLocaleUpperCase(code) + name.slice(1)
  } catch {
    // Invalid or unsupported locale code — fall back to the code itself.
  }
  return code.toUpperCase()
}

export const i18n = createI18n({
  legacy: false,
  locale: DEFAULT_LOCALE,
  fallbackLocale: DEFAULT_LOCALE,
  messages
})
