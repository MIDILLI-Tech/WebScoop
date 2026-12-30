import type { FilterConfig, ResourceType } from './types'
import { URL } from 'node:url'
import { extname } from 'node:path'
import { MIME_TO_EXT } from './storage'

/** "https://cdn.example.com/a", "*.example.com" and "cdn.example.com" name the same host. */
function normalizeDomainEntry(entry: string): string {
  const value = entry.trim().toLowerCase().replace(/^\*\./, '').replace(/^\./, '')
  if (!value) return ''
  try {
    return new URL(value.includes('://') ? value : `http://${value}`).hostname.replace(/\.$/, '')
  } catch {
    return ''
  }
}

/** Common multi-label public suffixes for same-domain matching (PSL-lite). */
const MULTI_LABEL_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk',
  'co.jp', 'or.jp', 'ne.jp', 'ac.jp',
  'com.au', 'net.au', 'org.au', 'edu.au',
  'co.nz', 'net.nz', 'org.nz',
  'com.br', 'net.br', 'org.br',
  'com.tr', 'net.tr', 'org.tr', 'web.tr', 'bel.tr', 'gen.tr', 'k12.tr', 'pol.tr',
  'com.cn', 'net.cn', 'org.cn',
  'com.mx', 'com.ar', 'com.co',
  'co.in', 'net.in', 'org.in',
  'co.za', 'com.sg', 'com.hk', 'co.kr',
  'com.tw', 'co.il', 'com.sa'
])

/** Names that country domains use as a suffix: metu.edu.tr, gov.pl, com.ua, ... */
const GENERIC_SECOND_LEVEL = /^(ac|co|com|edu|gob|gouv|gov|mil|net|org|sch)\.[a-z]{2}$/

/** Extensions that usually serve HTML pages with links to follow. */
const PAGE_EXTENSIONS = new Set(['.html', '.htm', '.xhtml', '.php', '.asp', '.aspx', '.jsp'])

/** Other endings of page addresses, and versions such as /docs/2.1. */
const PAGE_LIKE_EXTENSION = /^\.(php\d|shtml|jspx|cfm|do|cgi|\d+)$/

/** "PDF", "pdf" and ".html, .css" as typed by users become ".pdf", ".html", ".css". */
function normalizeExtensions(extensions: string[]): string[] {
  return extensions
    .flatMap((entry) => entry.toLowerCase().split(/[\s,;]+/))
    .filter(Boolean)
    .map((entry) => `.${entry.replace(/^[*.]+/, '')}`)
}

export class FilterEngine {
  private config: FilterConfig
  private maxDepth: number
  private maxFileSize: number
  private domainRestriction: 'same-host' | 'same-domain' | 'any'
  private allowedAssetDomains: Set<string>
  private maxExternalDepth: number
  private seedHost: string
  private seedDomain: string

  constructor(
    config: FilterConfig,
    maxDepth: number,
    maxFileSize: number,
    domainRestriction: 'same-host' | 'same-domain' | 'any',
    seedUrl: string,
    maxExternalDepth = 0,
    allowedAssetDomains: string[] = []
  ) {
    this.config = {
      ...config,
      includeExtensions: normalizeExtensions(config.includeExtensions),
      excludeExtensions: normalizeExtensions(config.excludeExtensions)
    }
    this.maxDepth = maxDepth
    this.maxFileSize = maxFileSize
    this.domainRestriction = domainRestriction
    this.allowedAssetDomains = new Set(
      allowedAssetDomains
        .flatMap((entry) => entry.split(/[\s,;]+/))
        .map(normalizeDomainEntry)
        .filter(Boolean)
    )
    this.maxExternalDepth = maxExternalDepth

    const parsed = new URL(seedUrl)
    this.seedHost = parsed.hostname
    this.seedDomain = this.extractDomain(parsed.hostname)
  }

  /**
   * The start page is always visited for its links, even outside the include patterns.
   * `asset` marks a file (image, CSS, JS, ...) that may come from an allowed CDN
   * domain while the page restriction stays as it is.
   */
  shouldCrawl(url: string, depth: number, isStartPage = false, asset = false): boolean {
    if (this.maxDepth > 0 && depth > this.maxDepth) return false

    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      return false
    }

    // Protocol check
    if (!['http:', 'https:'].includes(parsed.protocol)) return false

    // Domain restriction
    const assetAllowed = asset && this.isAssetDomainAllowed(parsed.hostname)
    if (!this.isDomainAllowed(parsed.hostname) && !assetAllowed) return false

    // Separate recursion cap for other domains when following all links.
    // Files of an allowed CDN domain belong to every page, so the cap does not apply.
    if (!assetAllowed && this.maxExternalDepth > 0 && this.isExternalHost(parsed.hostname) && depth > this.maxExternalDepth) {
      return false
    }

    return this.passesFileFilters(parsed, isStartPage)
  }

  /** False when the user's extension or address filters leave this file out. */
  isFileWanted(url: string): boolean {
    return URL.canParse(url) && this.passesFileFilters(new URL(url), false)
  }

  private passesFileFilters(parsed: URL, isStartPage: boolean): boolean {
    // Extension filters
    const ext = extname(parsed.pathname).toLowerCase()
    if (this.config.excludeExtensions.length > 0) {
      if (ext && this.config.excludeExtensions.includes(ext)) return false
    }
    if (this.config.includeExtensions.length > 0) {
      // Pages are still visited to find the wanted files behind them;
      // shouldPersist() keeps them out of the saved result.
      const mayBePage = !ext || PAGE_EXTENSIONS.has(ext) || PAGE_LIKE_EXTENSION.test(ext)
      if (!mayBePage && !this.config.includeExtensions.includes(ext)) return false
    }

    // URL pattern filters
    const urlStr = parsed.toString()
    if (this.config.excludePatterns.length > 0) {
      for (const pattern of this.config.excludePatterns) {
        try {
          if (new RegExp(pattern, 'i').test(urlStr)) return false
        } catch { /* skip invalid regex */ }
      }
    }
    return isStartPage || this.matchesIncludePatterns(urlStr)
  }

  matchesIncludePatterns(url: string): boolean {
    if (this.config.includePatterns.length === 0) return true
    return this.config.includePatterns.some((pattern) => {
      try {
        return new RegExp(pattern, 'i').test(url)
      } catch {
        return false // skip invalid regex
      }
    })
  }

  shouldDownloadByMime(mimeType: string): boolean {
    const mime = mimeType.split(';')[0].trim().toLowerCase()

    if (this.config.excludeMimeTypes.length > 0) {
      if (this.config.excludeMimeTypes.some((m) => mime.includes(m))) return false
    }
    if (this.config.includeMimeTypes.length > 0) {
      if (!this.config.includeMimeTypes.some((m) => mime.includes(m))) return false
    }

    return true
  }

  shouldPersist(url: string, contentType: string): boolean {
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      return false
    }

    const ext = extname(parsed.pathname).toLowerCase()
    const mime = contentType.split(';')[0].trim().toLowerCase()
    const inferredExtensions = this.getExtensionsForMime(mime)

    if (this.config.excludeExtensions.length > 0) {
      if ((ext && this.config.excludeExtensions.includes(ext)) || inferredExtensions.some((value) => this.config.excludeExtensions.includes(value))) {
        return false
      }
    }

    if (this.config.includeExtensions.length > 0) {
      // /get.php?id=1 can deliver a PDF, and /File:Photo.png can be a page.
      if (inferredExtensions.some((value) => this.config.includeExtensions.includes(value))) return true
      const pageNamedLikeFile = mime.includes('html') && !PAGE_EXTENSIONS.has(ext)
      return !!ext && !pageNamedLikeFile && this.config.includeExtensions.includes(ext)
    }

    return true
  }

  shouldDownloadBySize(size: number): boolean {
    if (this.maxFileSize === 0) return true
    return size <= this.maxFileSize
  }

  /** True when the host belongs to a different registrable domain than the seed. */
  isExternal(url: string): boolean {
    try {
      return this.isExternalHost(new URL(url).hostname)
    } catch {
      return false
    }
  }

  private isExternalHost(hostname: string): boolean {
    return this.extractDomain(hostname) !== this.seedDomain
  }

  isDomainAllowed(hostname: string): boolean {
    switch (this.domainRestriction) {
      case 'same-host':
        return hostname.toLowerCase() === this.seedHost.toLowerCase()
      case 'same-domain':
        return this.extractDomain(hostname) === this.seedDomain
      case 'any':
        return true
    }
  }

  /** True when the host is a CDN domain allowed for files (images, CSS, JS, ...). */
  isAssetDomainAllowed(hostname: string): boolean {
    const host = hostname.toLowerCase().replace(/\.$/, '')
    for (const domain of this.allowedAssetDomains) {
      if (host === domain || host.endsWith(`.${domain}`)) return true
    }
    return false
  }

  private extractDomain(hostname: string): string {
    // The last numbers of an IP address are not a domain
    if (/^[\d.]+$/.test(hostname)) return hostname
    const parts = hostname.toLowerCase().split('.')
    if (parts.length <= 2) return parts.join('.')

    // Multi-label public suffixes (co.uk, com.tr, ...) need 3 labels
    const lastTwo = parts.slice(-2).join('.')
    if (MULTI_LABEL_SUFFIXES.has(lastTwo) || GENERIC_SECOND_LEVEL.test(lastTwo)) {
      return parts.slice(-3).join('.')
    }
    return lastTwo
  }

  private getExtensionsForMime(mime: string): string[] {
    if (mime.includes('html')) return ['.html', '.htm']
    if (mime.includes('css')) return ['.css']
    if (mime.includes('javascript') || mime.includes('ecmascript')) return ['.js', '.mjs', '.cjs']
    if (mime === 'text/plain') return ['.txt']
    if (mime === 'application/json' || mime.endsWith('+json')) return ['.json']
    if (mime === 'application/xml' || mime === 'text/xml' || mime.endsWith('+xml')) return ['.xml']
    if (mime === 'application/pdf') return ['.pdf']
    if (mime.startsWith('image/jpeg')) return ['.jpg', '.jpeg']
    if (mime.startsWith('image/png')) return ['.png']
    if (mime.startsWith('image/gif')) return ['.gif']
    if (mime.startsWith('image/webp')) return ['.webp']
    if (mime.startsWith('image/svg')) return ['.svg']
    if (mime === 'font/sfnt') return ['.ttf', '.otf']
    return MIME_TO_EXT[mime] ? [MIME_TO_EXT[mime]] : []
  }
}

export function guessResourceType(url: string, contentType?: string): ResourceType {
  if (contentType) {
    const mime = contentType.split(';')[0].trim().toLowerCase()
    if (mime.includes('html')) return 'html'
    if (mime.includes('css')) return 'css'
    if (mime.includes('javascript') || mime.includes('ecmascript')) return 'js'
    if (mime.startsWith('image/')) return 'image'
    if (mime.startsWith('font/') || mime.includes('woff') || mime.includes('opentype')) return 'font'
    if (mime.startsWith('video/') || mime.startsWith('audio/')) return 'media'
  }

  let pathname: string
  try {
    pathname = new URL(url, 'http://localhost').pathname
  } catch {
    return 'other'
  }
  const ext = extname(pathname).toLowerCase()
  const map: Record<string, ResourceType> = {
    '.html': 'html', '.htm': 'html', '.xhtml': 'html',
    '.css': 'css',
    '.js': 'js', '.mjs': 'js', '.cjs': 'js',
    '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.gif': 'image',
    '.svg': 'image', '.webp': 'image', '.ico': 'image', '.avif': 'image', '.bmp': 'image',
    '.woff': 'font', '.woff2': 'font', '.ttf': 'font', '.otf': 'font', '.eot': 'font',
    '.mp4': 'media', '.webm': 'media', '.mp3': 'media', '.ogg': 'media',
    '.wav': 'media', '.flac': 'media', '.m4a': 'media'
  }

  return map[ext] || 'other'
}
