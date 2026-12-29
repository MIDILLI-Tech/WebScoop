/** "https://https://example.com" comes from pasting an address behind a prefilled "https://". */
export function removeDoubledScheme(value: string): string {
  return value.trim().replace(/^(?:https?:\/\/)+(?=https?:\/\/)/i, '')
}

/** Web address as typed, with "https://" when it has no scheme; null when it is not a web address. */
export function normalizeUrl(raw: string): string | null {
  let value = removeDoubledScheme(raw)
  if (!value) return null
  // Protocol-relative addresses are web addresses with the default scheme.
  if (value.startsWith('//')) value = `https:${value}`
  const scheme = /^([a-z][a-z\d+.-]*):/i.exec(value)?.[1]?.toLowerCase()
  if (scheme) {
    if (scheme === 'http' || scheme === 'https') {
      if (!/^https?:\/\//i.test(value)) return null
    } else {
      // "example.com:8080" and "localhost:8080" are host names with a port.
      const hostWithPort = /^[a-z][a-z\d.-]*:\d+(?:[/?#]|$)/i.test(value)
      const knownScheme = /^(?:mailto|tel|sms|data|javascript|blob|file|ftp|ftps|ws|wss|about|urn|news|irc|ssh|git)$/i.test(scheme)
      if (knownScheme || !hostWithPort) return null
    }
  }
  const candidate = /^https?:\/\//i.test(value) ? value : `https://${value}`
  // "ftp://example.com" must not become a page on a server named "ftp"
  if (/^https?:\/\/[a-z][a-z\d+.-]*:\/\//i.test(candidate)) return null
  try {
    return new URL(candidate).hostname ? candidate : null
  } catch {
    return null
  }
}
