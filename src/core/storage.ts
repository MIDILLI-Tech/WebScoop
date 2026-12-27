import { mkdir, writeFile, stat, rename, copyFile, unlink } from 'node:fs/promises'
import { dirname, join, extname, posix } from 'node:path'
import { normalizeUrl } from './queue'

export const MIME_TO_EXT: Record<string, string> = {
  'text/html': '.html',
  'application/xhtml+xml': '.xhtml',
  'text/css': '.css',
  'text/javascript': '.js',
  'application/javascript': '.js',
  'application/json': '.json',
  'application/xml': '.xml',
  'text/xml': '.xml',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/svg+xml': '.svg',
  'image/webp': '.webp',
  'image/bmp': '.bmp',
  'image/x-icon': '.ico',
  'image/avif': '.avif',
  'font/woff': '.woff',
  'font/woff2': '.woff2',
  'font/ttf': '.ttf',
  'font/otf': '.otf',
  'application/font-woff': '.woff',
  'application/font-woff2': '.woff2',
  'application/x-font-ttf': '.ttf',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'audio/mpeg': '.mp3',
  'audio/ogg': '.ogg',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'text/csv': '.csv',
  'text/markdown': '.md',
  'text/calendar': '.ics',
  'application/x-javascript': '.js',
  'application/ecmascript': '.js',
  'text/ecmascript': '.js',
  'application/ld+json': '.json',
  'application/manifest+json': '.json',
  'application/rss+xml': '.xml',
  'application/atom+xml': '.xml',
  'image/jpg': '.jpg',
  'image/vnd.microsoft.icon': '.ico',
  'font/sfnt': '.ttf',
  'application/vnd.ms-fontobject': '.eot',
  'application/wasm': '.wasm',
  'video/ogg': '.ogv',
  'audio/mp4': '.m4a',
  'audio/wav': '.wav',
  'application/zip': '.zip',
  'application/x-zip-compressed': '.zip',
  'application/gzip': '.gz',
  'application/x-7z-compressed': '.7z',
  'application/vnd.rar': '.rar',
  'application/msword': '.doc',
  'application/vnd.ms-excel': '.xls',
  'application/vnd.ms-powerpoint': '.ppt',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
  'application/epub+zip': '.epub',
  'text/vtt': '.vtt',
  'audio/aac': '.aac',
  'audio/flac': '.flac',
  'audio/x-flac': '.flac',
  'audio/x-wav': '.wav',
  'audio/webm': '.weba',
  'audio/x-m4a': '.m4a',
  'video/quicktime': '.mov',
  'video/x-matroska': '.mkv',
  'video/x-msvideo': '.avi',
  'video/mpeg': '.mpeg',
  'image/tiff': '.tif',
  'image/apng': '.apng',
  'application/rtf': '.rtf',
  'text/rtf': '.rtf',
  'application/vnd.oasis.opendocument.text': '.odt',
  'application/vnd.oasis.opendocument.spreadsheet': '.ods',
  'application/vnd.oasis.opendocument.presentation': '.odp',
  'application/x-gzip': '.gz',
  'application/x-tar': '.tar',
  'application/x-bzip2': '.bz2',
  'application/x-xz': '.xz',
  'application/x-rar-compressed': '.rar',
  'application/vnd.android.package-archive': '.apk'
}
const KNOWN_EXT = new Set([...Object.values(MIME_TO_EXT), '.mjs', '.cjs', '.jpeg', '.map'])

// Dynamic server extensions that break offline browsing when served as HTML
const DYNAMIC_HTML_EXT = /^\.(php[0-9]?|asp|aspx|ashx|axd|jsp|cgi|pl|shtml)$/i
const HTML_EXT = /^\.(html?|xhtml|xht)$/i

/** A page that an older version saved without .html, so that it did not open. */
export function isOldPageFile(localPath: string, contentType = ''): boolean {
  return /html/i.test(contentType) && !HTML_EXT.test(extname(localPath))
}

export class FileStorage {
  private outputDir: string
  private writtenFiles = new Map<string, string>() // url -> localPath
  // lower-cased relativePath -> owner url: Windows and macOS treat About.html
  // and about.html as the same file
  private pathOwners = new Map<string, string>()
  // address form used by the queue -> canonical url, for links such as
  // /index.html to a page that was downloaded as /
  private aliases = new Map<string, string>()
  private originalUrls = new Map<string, string>() // canonical url -> url as crawled
  private restoredUrls = new Set<string>() // canonical urls saved by an earlier run

  constructor(outputDir: string) {
    this.outputDir = outputDir
  }

  /**
   * Save downloaded content to disk.
   * Returns the relative path (from output root) where the file was saved.
   *
   * When `ownerUrl` is given, colliding paths from different URLs are
   * uniquified (suffix _1, _2, ...) so nothing is silently overwritten.
   * Post-processing rewrites call save() without an owner to update files
   * in place.
   */
  async save(
    relativePath: string,
    data: Buffer,
    contentType?: string,
    ownerUrl?: string
  ): Promise<string> {
    const finalPath = this.resolveFinalPath(relativePath, contentType, ownerUrl)
    const absolutePath = join(this.outputDir, finalPath)

    // Ensure directory exists
    await this.makeFolder(finalPath)

    // Write file
    await writeFile(absolutePath, data)

    return finalPath
  }

  /**
   * Move a streamed temp file into the output directory without ever
   * loading it into memory. Falls back to copy+delete when temp and output
   * live on different drives (rename fails across devices).
   */
  async saveFromFile(
    tempPath: string,
    relativePath: string,
    contentType?: string,
    ownerUrl?: string
  ): Promise<string> {
    const finalPath = this.resolveFinalPath(relativePath, contentType, ownerUrl)
    const absolutePath = join(this.outputDir, finalPath)

    await this.makeFolder(finalPath)

    try {
      await rename(tempPath, absolutePath)
    } catch {
      await copyFile(tempPath, absolutePath)
      await unlink(tempPath).catch(() => {})
    }

    return finalPath
  }

  private resolveFinalPath(
    relativePath: string,
    contentType: string | undefined,
    ownerUrl: string | undefined
  ): string {
    let finalPath = this.fixExtension(relativePath, contentType, ownerUrl)

    if (ownerUrl) {
      const owner = this.pathOwners.get(finalPath.toLowerCase())
      if (owner && owner !== ownerUrl) {
        finalPath = this.uniquePath(finalPath, ownerUrl)
      }
      this.pathOwners.set(finalPath.toLowerCase(), ownerUrl)
    }

    return finalPath
  }

  private fixExtension(relativePath: string, contentType?: string, ownerUrl = ''): string {
    if (!contentType) return relativePath
    const mime = contentType.split(';')[0].trim().toLowerCase()
    const correctExt = MIME_TO_EXT[mime]

    // Addresses without an extension (/avatar/1, /css2?family=x) get the path
    // of a page; an image or style sheet would not work as index.html.
    const page = /^(.+)\/index\.html$/.exec(relativePath)
    if (page && mime && !mime.includes('html') && !/\/index\.html?([?#]|$)/i.test(ownerUrl)) {
      const name = page[1].includes('/') ? page[1] : `${page[1]}/index`
      return name + (correctExt ?? '.bin')
    }
    if (!correctExt) return relativePath

    const currentExt = extname(relativePath).toLowerCase()
    if (!currentExt) {
      return relativePath + correctExt
    }
    // e.g. text/html served as page.php -> page.html so it opens offline
    if (mime === 'text/html' && DYNAMIC_HTML_EXT.test(currentExt)) {
      return relativePath.slice(0, -currentExt.length) + correctExt
    }
    // A page whose address only looks like a file (/docs/2.1) becomes a folder,
    // so that it opens offline and /docs/2.1/intro has a place.
    // style.php or bundle.min: browsers go by the extension of local files.
    if (
      !correctExt.endsWith('html') &&
      (DYNAMIC_HTML_EXT.test(currentExt) ||
        (['.css', '.js', '.svg'].includes(correctExt) && !KNOWN_EXT.has(currentExt) && !HTML_EXT.test(currentExt)))
    ) {
      return relativePath + correctExt
    }
    if (correctExt.endsWith('html') && !HTML_EXT.test(currentExt)) {
      return `${relativePath}/index.html`
    }
    return relativePath
  }

  private uniquePath(path: string, ownerUrl: string): string {
    const ext = extname(path)
    const base = ext ? path.slice(0, -ext.length) : path
    for (let i = 1; ; i++) {
      const candidate = `${base}_${i}${ext}`
      const owner = this.pathOwners.get(candidate.toLowerCase())
      if (!owner || owner === ownerUrl) return candidate
    }
  }

  /**
   * Register a URL → local path mapping (for URL rewriting).
   */
  register(url: string, localPath: string): void {
    const key = this.canonicalUrl(url)
    this.writtenFiles.set(key, localPath)
    this.originalUrls.set(key, url)
    const alias = normalizeUrl(url)
    if (!this.aliases.has(alias)) this.aliases.set(alias, key)
    this.restoredUrls.delete(key)
  }

  /**
   * Register a file saved by an earlier crawl run, so links to it can be
   * rewritten and a new download of the same URL reuses its path.
   */
  restore(url: string, localPath: string): void {
    this.register(url, localPath)
    this.pathOwners.set(localPath.toLowerCase(), url)
    this.restoredUrls.add(this.canonicalUrl(url))
  }

  /** True when the URL was only saved by an earlier run, not by this one. */
  isRestored(url: string): boolean {
    return this.restoredUrls.has(this.canonicalUrl(url))
  }

  /** The URL as crawled (keeps a trailing slash, which matters as a base URL). */
  getOriginalUrl(url: string): string {
    return this.originalUrls.get(this.canonicalUrl(url)) ?? url
  }

  /**
   * Create the folder of a file. Older versions saved a page such as /docs/2.1
   * as a file with the name that is a folder now; such a leftover is removed.
   */
  private async makeFolder(relativePath: string): Promise<void> {
    const folder = dirname(join(this.outputDir, relativePath))
    try {
      await mkdir(folder, { recursive: true })
    } catch (err) {
      let path = posix.dirname(relativePath.replace(/\\/g, '/'))
      for (; path !== '.' && path !== '/'; path = posix.dirname(path)) {
        const absolute = join(this.outputDir, path)
        const isFile = await stat(absolute).then((s) => s.isFile(), () => false)
        if (!isFile) continue
        if (this.pathOwners.has(path.toLowerCase())) throw err // belongs to this download
        await unlink(absolute)
        await mkdir(folder, { recursive: true })
        return
      }
      throw err
    }
  }

  /**
   * Look up the local path for a given URL.
   */
  getLocalPath(url: string): string | null {
    return (
      this.writtenFiles.get(this.canonicalUrl(url)) ??
      this.writtenFiles.get(this.aliases.get(normalizeUrl(url)) ?? '') ??
      null
    )
  }

  /** Canonical form so `site.com`, `site.com/`, `site.com/#x` all match. */
  private canonicalUrl(url: string): string {
    try {
      const parsed = new URL(url)
      parsed.hash = ''
      let pathname = parsed.pathname
      if (pathname.length > 1 && pathname.endsWith('/')) {
        pathname = pathname.slice(0, -1)
      }
      return `${parsed.protocol}//${parsed.host.toLowerCase()}${pathname}${parsed.search}`
    } catch {
      return url
    }
  }

  /**
   * Returns all registered URL → path mappings.
   */
  getAllMappings(): Map<string, string> {
    return new Map(this.writtenFiles)
  }

  /**
   * Check if a file exists at the given relative path.
   */
  async exists(relativePath: string): Promise<boolean> {
    try {
      await stat(join(this.outputDir, relativePath))
      return true
    } catch {
      return false
    }
  }

  get root(): string {
    return this.outputDir
  }
}
