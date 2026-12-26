type MessageTree = { [key: string]: string | MessageTree }

const FALLBACK_LOCALE = 'en'

// The renderer translation files are the single source of truth. Every JSON
// file in that folder becomes an available locale (de.json → de).
const localeModules = import.meta.glob<MessageTree>('../renderer/src/i18n/*.json', {
  eager: true,
  import: 'default'
})

const messages: Record<string, MessageTree> = {}
for (const [path, localeMessages] of Object.entries(localeModules)) {
  const code = path.replace(/^.*\//, '').replace(/\.json$/i, '')
  messages[code] = localeMessages
}

/** First system language that has a translation (pt-BR → pt); English when none has. */
export function detectLocale(systemLanguages: readonly string[]): string {
  for (const language of systemLanguages) {
    const code = language.split(/[-_.@]/)[0].toLowerCase()
    if (Object.prototype.hasOwnProperty.call(messages, code)) return code
  }
  return FALLBACK_LOCALE
}

function lookup(locale: string, key: string): string | undefined {
  if (!Object.prototype.hasOwnProperty.call(messages, locale)) return undefined
  let node: string | MessageTree | undefined = messages[locale]
  for (const part of key.split('.')) {
    if (!node || typeof node === 'string') return undefined
    node = node[part]
  }
  return typeof node === 'string' ? node : undefined
}

/** Translate a main-process string. Falls back to English, then to the key. */
export function mainT(
  locale: string,
  key: string,
  params: Record<string, string> = {}
): string {
  const template = lookup(locale, key) ?? lookup(FALLBACK_LOCALE, key) ?? key
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name) ? params[name] : match
  )
}
