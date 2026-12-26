import type { AppSettings, ProxyConfig } from '../core/types'

/** Proxy from the app settings; null when its host or port cannot be used. */
export function proxyFromSettings(
  settings: Pick<AppSettings, 'proxyHost' | 'proxyPort' | 'proxyUsername' | 'proxyPassword'>
): ProxyConfig | null {
  // Often pasted as an address: http://proxy.example.com/
  const host = String(settings.proxyHost ?? '').trim().replace(/^[a-z][a-z\d]*:\/\//i, '').replace(/\/+$/, '')
  const port = Number(settings.proxyPort)
  if (!host || !URL.canParse(`http://${host}:1/`)) return null
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null
  return {
    host,
    port,
    username: settings.proxyUsername || undefined,
    password: settings.proxyPassword || undefined,
    protocol: 'http'
  }
}
