import { createI18n } from 'vue-i18n'
import de from './de.json'
import en from './en.json'
import tr from './tr.json'

export const i18n = createI18n({
  legacy: false,
  locale: 'en',
  fallbackLocale: 'en',
  messages: { de, en, tr }
})
