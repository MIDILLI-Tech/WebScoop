import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'

/** The format allows 50 MB per file; a small .gz must not unpack to more than this. */
const MAX_FILE_BYTES = 100 * 1024 * 1024
const MAX_FILES = 500
const MAX_PAGES = 50_000

export interface SitemapFile {
  /** Addresses listed in the file, as written. */
  urls: string[]
  /** True when they are further sitemap files instead of pages. */
  isIndex: boolean
}

export interface SitemapPages {
  pages: string[]
  /** Sitemap files that were read. */
  files: number
  /** True when a limit left files or pages out. */
  truncated: boolean
}

function decodeXml(value: string): string {
  const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(value)
  if (cdata) return cdata[1].trim()
  const names: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
  return value
    .replace(/&(?:(amp|lt|gt|quot|apos)|#(\d{1,6})|#x([\da-f]{1,5}));/gi, (_full, name, dec, hex) =>
      name ? names[name.toLowerCase()] : String.fromCodePoint(dec ? parseInt(dec, 10) : parseInt(hex, 16))
    )
    .trim()
}

/** Read a sitemap, a sitemap index or a plain list of addresses. */
export function parseSitemap(content: string): SitemapFile {
  const text = content.replace(/^\uFEFF/, '').replace(/<!--[\s\S]*?-->/g, '')
  const root = /<(?:([A-Za-z_][\w.-]*):)?(urlset|sitemapindex)\b/i.exec(text)
  if (root) {
    const prefix = root[1]
    const isIndex = root[2].toLowerCase() === 'sitemapindex'
    const escapedPrefix = prefix?.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const elementPrefix = escapedPrefix ? `(?:${escapedPrefix}:)?` : ''
    // <image:loc> and <video:content_loc> name files of a page, not pages
    const locPattern = new RegExp(
      `<${elementPrefix}loc(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${elementPrefix}loc\\s*>`,
      'gi'
    )
    const urls = [...text.matchAll(locPattern)].map((match) => decodeXml(match[1]))
    return { urls: urls.filter(Boolean), isIndex }
  }
  const lines = text.split(/\r?\n/).map((line) => line.trim())
  return { urls: lines.filter((line) => /^https?:\/\/\S+$/i.test(line)), isIndex: false }
}

/** Text of a downloaded sitemap; many sites store it as sitemap.xml.gz. */
export async function sitemapText(data: Buffer): Promise<string> {
  const isGzip = data[0] === 0x1f && data[1] === 0x8b
  const plain = isGzip ? await promisify(gunzip)(data, { maxOutputLength: MAX_FILE_BYTES }) : data
  return plain.toString('utf-8')
}

/**
 * Collect the pages of all sitemaps, following index files. `fetchFile` returns
 * null for a file that cannot be read; the others are still used.
 */
export async function collectSitemapPages(
  sitemaps: string[],
  fetchFile: (url: string) => Promise<Buffer | null>
): Promise<SitemapPages> {
  const pages = new Set<string>()
  const queue = [...new Set(sitemaps)]
  const seen = new Set(queue)
  let files = 0

  for (let i = 0; i < queue.length; i++) {
    if (i >= MAX_FILES) return { pages: [...pages], files, truncated: true }
    const data = await fetchFile(queue[i])
    if (!data) continue
    const { urls, isIndex } = await sitemapText(data).then(parseSitemap, () => ({ urls: [], isIndex: false }))
    files++
    for (const raw of urls) {
      if (!URL.canParse(raw, queue[i])) continue
      const { href, protocol } = new URL(raw, queue[i])
      if (protocol !== 'http:' && protocol !== 'https:') continue
      if (!isIndex) {
        if (pages.size >= MAX_PAGES) return { pages: [...pages], files, truncated: true }
        pages.add(href)
      } else if (!seen.has(href)) {
        seen.add(href)
        queue.push(href)
      }
    }
  }
  return { pages: [...pages], files, truncated: false }
}
