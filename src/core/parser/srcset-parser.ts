export interface SrcsetEntry {
  url: string
  /** "2x", "300w" or empty. */
  descriptor: string
}

/**
 * Split an HTML srcset value ("url1 300w, url2 600w, url3") the way browsers
 * do: an address ends at a space, so commas inside it are part of it. Only
 * commas at its end separate it from the next entry.
 */
export function splitSrcset(srcset: string): SrcsetEntry[] {
  const entries: SrcsetEntry[] = []
  const pattern = /[\s,]*(\S+)/y
  let match: RegExpExecArray | null
  while ((match = pattern.exec(srcset))) {
    const url = match[1].replace(/,+$/, '')
    let descriptor = ''
    if (url === match[1]) {
      const end = srcset.indexOf(',', pattern.lastIndex)
      descriptor = srcset.slice(pattern.lastIndex, end < 0 ? undefined : end).trim()
      pattern.lastIndex = end < 0 ? srcset.length : end
    }
    if (url) entries.push({ url, descriptor })
  }
  return entries
}

/** Image addresses of a srcset value, without descriptors. */
export function parseSrcset(srcset: string): string[] {
  return splitSrcset(srcset)
    .map((entry) => entry.url)
    .filter((url) => !url.startsWith('data:'))
}
