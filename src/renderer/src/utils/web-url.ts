/** "https://https://example.com" comes from pasting an address behind a prefilled "https://". */
export function removeDoubledScheme(value: string): string {
  return value.trim().replace(/^(?:https?:\/\/)+(?=https?:\/\/)/i, '')
}

/** Web address as typed, with "https://" when it has no scheme; null when it is not a web address. */
export function normalizeUrl(raw: string): string | null {
  const value = removeDoubledScheme(raw)
  if (!value) return null
  const candidate = /^https?:\/\//i.test(value) ? value : `https://${value}`
  // "ftp://example.com" must not become a page on a server named "ftp"
  if (/^https?:\/\/[a-z][a-z\d+.-]*:\/\//i.test(candidate)) return null
  try {
    return new URL(candidate).hostname ? candidate : null
  } catch {
    return null
  }
}
