import 'vuetify/styles'
import { createVuetify } from 'vuetify'
import * as components from 'vuetify/components'
import * as directives from 'vuetify/directives'

export const vuetify = createVuetify({
  components,
  directives,
  theme: {
    defaultTheme: 'light',
    themes: {
      light: {
        dark: false,
        colors: {
          primary: '#1565C0',
          secondary: '#00897B',
          accent: '#FF6F00',
          error: '#D32F2F',
          warning: '#F57C00',
          info: '#0288D1',
          success: '#2E7D32',
          background: '#FAFAFA',
          surface: '#FFFFFF'
        },
        // Vuetify's default (0.6) leaves hints below 4.5:1 on light surfaces.
        variables: { 'medium-emphasis-opacity': 0.7 }
      },
      dark: {
        dark: true,
        colors: {
          primary: '#42A5F5',
          'on-primary': '#000000',
          secondary: '#4DB6AC',
          accent: '#FFB74D',
          error: '#EF5350',
          warning: '#FFA726',
          info: '#29B6F6',
          success: '#66BB6A',
          'on-success': '#000000',
          background: '#121212',
          surface: '#1E1E1E'
        }
      }
    }
  },
  defaults: {
    VBtn: { variant: 'flat', density: 'compact', size: 'small' },
    VTextField: { variant: 'outlined', density: 'compact' },
    VSelect: { variant: 'outlined', density: 'compact' },
    VSwitch: { color: 'primary', density: 'compact', size: 'small' },
    VSlider: { color: 'primary' },
    VCard: { elevation: 0 },
    VList: { density: 'compact' },
    VListItem: { density: 'compact' },
    VChip: { size: 'small' },
    VAlert: { density: 'compact' },
    VRow: { density: 'compact' }
  }
})

/**
 * Apply the user's interface size preference globally through Vuetify's root
 * defaults (so dialogs and menus follow it too) plus a class on <html> for the
 * CSS density tiers of fields, switches, spacing, etc.
 * 'large' matches the original/default Vuetify look.
 */
export function applyUiSize(pref: 'minimal' | 'compact' | 'large' | undefined): void {
  const level = pref === 'minimal' || pref === 'large' ? pref : 'compact'
  const size = level === 'minimal' ? 'x-small' : level === 'large' ? 'default' : 'small'
  const root = vuetify.defaults.value as unknown as
    | Record<string, Record<string, unknown>>
    | undefined
  if (root?.VBtn) root.VBtn.size = size
  if (root?.VSwitch) root.VSwitch.size = size
  if (root?.VRow) root.VRow.density = level === 'large' ? 'default' : 'compact'
  const html = document.documentElement
  html.classList.remove('ui-minimal', 'ui-compact', 'ui-large')
  html.classList.add(`ui-${level}`)
}
