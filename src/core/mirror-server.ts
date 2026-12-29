import { createReadStream, existsSync } from 'node:fs'
import { readFile, readdir, stat } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { findProjectIndexFile } from './project-index'
import { MARKUP, getBaseHref, replaceBaseHref, urlToFilePath } from './url-rewriter'

/**
 * Local HTTP server for an offline mirror.
 *
 * Saved pages are rewritten to relative paths, but real sites also use
 * root-relative URLs and client-side routers that read location.pathname
 * (VitePress, SPAs). Those break under file://. Serving <outputDir>/<host>
 * as the web root reproduces the original URL layout so those pages work
 * in a regular browser tab while the app is running.
 */

export interface MirrorSite {
  /** Directory served as the web root (normally <outputDir>/<hostname>). */
  rootDir: string
  /** Holds the folders of all hosts, for files the site loads from another one. */
  outputDir?: string
  /** URL path (plus query) of the entry page, for example "/help/". */
  entryPath: string
  /** Absolute local file served for the entry path. */
  entryFile: string
}

export interface MirrorServer {
  /** Full URL of the entry page on the local server. */
  url: string
  port: number
  close(): Promise<void>
}

export interface MirrorServerOptions {
  host?: string
  port?: number
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.xhtml': 'application/xhtml+xml; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.vtt': 'text/vtt; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.apng': 'image/apng',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.eot': 'application/vnd.ms-fontobject',
  '.wasm': 'application/wasm',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.mpeg': 'video/mpeg',
  '.mpg': 'video/mpeg',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
  '.weba': 'audio/webm',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
  '.7z': 'application/x-7z-compressed',
  '.rar': 'application/vnd.rar',
  '.tar': 'application/x-tar',
  '.bz2': 'application/x-bzip2',
  '.xz': 'application/x-xz',
  '.doc': 'application/msword',
  '.xls': 'application/vnd.ms-excel',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.odt': 'application/vnd.oasis.opendocument.text',
  '.ods': 'application/vnd.oasis.opendocument.spreadsheet',
  '.odp': 'application/vnd.oasis.opendocument.presentation',
  '.rtf': 'application/rtf',
  '.epub': 'application/epub+zip',
  '.apk': 'application/vnd.android.package-archive',
  '.csv': 'text/csv; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.ics': 'text/calendar; charset=utf-8'
}

function encodeUrlPath(relativePath: string): string {
  return relativePath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
}

/** URL path for an index file, relative to the served root. */
function entryPathForFile(rootDir: string, filePath: string): string {
  const rel = relative(resolve(rootDir), resolve(filePath)).split(sep).join('/')
  const nestedIndex = /^(.*)\/index\.html?$/i.exec(rel)
  if (nestedIndex) return `/${encodeUrlPath(nestedIndex[1])}/`
  if (/^index\.html?$/i.test(rel)) return '/'
  return `/${encodeUrlPath(rel)}`
}

async function isFile(filePath: string): Promise<boolean> {
  return (await fileInfo(filePath))?.isFile === true
}

async function isDirectory(dirPath: string): Promise<boolean> {
  return (await fileInfo(dirPath))?.isDirectory === true
}

/**
 * Resolve the mirror folder and entry page to open for a project. The host
 * directory is the web root so root-relative URLs (for example VitePress
 * assets under /help/assets/) map to the saved files. Falls back to the
 * shallowest saved index page when the start URL's own page is missing.
 */
export async function resolveMirrorSite(
  outputDir: string,
  projectUrl: string
): Promise<MirrorSite | null> {
  if (!outputDir || !existsSync(outputDir)) return null

  let parsed: URL
  try {
    parsed = new URL(projectUrl)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null

  let startRelative = urlToFilePath(projectUrl)
  // Pages such as /docs/2.1 are saved as a folder
  if (await isDirectory(join(outputDir, startRelative))) startRelative += '/index.html'
  const hostFolder = startRelative.split('/')[0]
  let rootDir = join(outputDir, hostFolder)
  if (!(await isDirectory(rootDir))) rootDir = outputDir

  const startFile = join(outputDir, startRelative)
  if (await isFile(startFile)) {
    // /docs/intro is saved as docs/intro/index.html and its links are relative
    // to that folder, so the browser needs the trailing slash to resolve them.
    let entryPathname = parsed.pathname || '/'
    if (
      !parsed.search &&
      startRelative.endsWith('/index.html') &&
      !entryPathname.endsWith('/') &&
      !/\/index\.html$/i.test(entryPathname)
    ) {
      entryPathname += '/'
    }
    return {
      rootDir,
      outputDir,
      entryPath: `${entryPathname}${parsed.search}`,
      entryFile: startFile
    }
  }

  const fallback = await findProjectIndexFile(outputDir, projectUrl)
  if (!fallback) return null

  // Keep the entry inside the served root even if the fallback index was
  // found somewhere else in the output folder.
  const rel = relative(resolve(rootDir), resolve(fallback))
  const fallbackRoot = rel.startsWith('..') || isAbsolute(rel) ? outputDir : rootDir
  return {
    rootDir: fallbackRoot,
    outputDir,
    entryPath: entryPathForFile(fallbackRoot, fallback),
    entryFile: fallback
  }
}

function decodePathname(pathname: string): string | null {
  try {
    const decoded = decodeURIComponent(pathname)
    return decoded.includes('\0') ? null : decoded
  } catch {
    return null
  }
}

/** Resolve a URL path inside rootDir; null when it would escape the root. */
function resolveInside(rootDir: string, urlPath: string): string | null {
  const root = resolve(rootDir)
  const candidate = resolve(root, urlPath.replace(/^\/+/, ''))
  const rel = relative(root, candidate)
  if (rel === '') return root
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null
  return candidate
}

/**
 * Links to another host lead to its folder next to the served one
 * ("../cdn.example.com/a.css"), which the browser requests as
 * /cdn.example.com/a.css. The site's own files come first.
 */
async function resolveRequest(site: MirrorSite, urlPath: string): Promise<string | null> {
  const ownPath = resolveInside(site.rootDir, urlPath)
  if (!ownPath || !site.outputDir || (await fileInfo(ownPath))) return ownPath
  const host = urlPath.split('/').find(Boolean)
  if (!host || !(await isDirectory(join(site.outputDir, host)))) return ownPath
  return resolveInside(site.outputDir, urlPath) ?? ownPath
}

async function findIndexFile(dir: string): Promise<string | null> {
  for (const name of ['index.html', 'index.htm']) {
    const candidate = join(dir, name)
    if (await isFile(candidate)) return candidate
  }
  return null
}

interface FileInfo {
  isFile: boolean
  isDirectory: boolean
  size: number
}

async function fileInfo(filePath: string): Promise<FileInfo | null> {
  try {
    const info = await stat(filePath)
    return { isFile: info.isFile(), isDirectory: info.isDirectory(), size: info.size }
  } catch {
    return null
  }
}

function parseRangeHeader(
  header: string | undefined,
  size: number
): { start: number; end: number } | null {
  if (!header || size <= 0) return null
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match || (match[1] === '' && match[2] === '')) return null

  let start: number
  let end: number
  if (match[1] === '') {
    const suffix = parseInt(match[2], 10)
    if (!Number.isFinite(suffix) || suffix <= 0) return null
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = parseInt(match[1], 10)
    end = match[2] === '' ? size - 1 : Math.min(parseInt(match[2], 10), size - 1)
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
    return null
  }
  return { start, end }
}

async function streamFile(
  filePath: string,
  res: ServerResponse,
  range?: { start: number; end: number }
): Promise<void> {
  try {
    await pipeline(createReadStream(filePath, range), res)
  } catch {
    res.destroy()
  }
}

const LINK_ATTRIBUTE =
  /((?:\s(?:[\w:-]*(?:href|src|poster|background)|data-(?:original|lazy|bg|background-image)|action)|<object\b[^>]*?\sdata)\s*=\s*)(['"])(\.\.?\/[^'"]*)\2/gi
const SRCSET_ATTRIBUTE = /(\s[\w-]*srcset\s*=\s*)(['"])([^'"]*)\2/gi
const CSS_URL_LINK = /(url\(\s*(?:&quot;|&#39;|['"])?)(\.\.?\/[^'")\s&]*)/gi
const CSS_ATTRIBUTE =
  /(\s(?:style|data-(?:original|lazy|bg|background-image))\s*=\s*)(['"])([\s\S]*?)\2/gi

type LinkResolver = (link: string) => string

function rewriteCssLinks(css: string, resolveLink: LinkResolver): string {
  return css.replace(CSS_URL_LINK, (_full, prefix: string, link: string) => prefix + resolveLink(link))
}

function rewriteTagLinks(tag: string, resolveLink: LinkResolver): string {
  return tag
    // The same attributes as in rewriteHtml, such as data-src of lazy images
    .replace(
      LINK_ATTRIBUTE,
      (_full, prefix: string, quote: string, link: string) => `${prefix}${quote}${resolveLink(link)}${quote}`
    )
    .replace(
      SRCSET_ATTRIBUTE,
      (_full, prefix: string, quote: string, value: string) =>
        `${prefix}${quote}${value.replace(/(^|,\s+)(\.\.?\/\S*[^\s,])/g, (_m, sep: string, link: string) => sep + resolveLink(link))}${quote}`
    )
    .replace(CSS_ATTRIBUTE, (full, prefix: string, quote: string, value: string) => {
      const rewritten = rewriteCssLinks(value, resolveLink)
      return rewritten === value ? full : `${prefix}${quote}${rewritten}${quote}`
    })
}

/** Rewrite markup tokens only; page text, scripts and raw-text elements stay as they are. */
function rewriteRootLinks(html: string, resolveLink: LinkResolver): string {
  return html.replace(MARKUP, (token: string, rawTag?: string) => {
    if (token.startsWith('<!--')) return token
    if (!rawTag) return rewriteTagLinks(token, resolveLink)
    const tag = rawTag.toLowerCase()
    const openingMatch = /^<([a-z][\w:-]*)\b[^>]*>/i.exec(token)
    if (!openingMatch) return token
    const opening = openingMatch[0]
    const rest = token.slice(opening.length)
    const closingMatch = new RegExp(`<\\/${tag}\\s*>\\s*$`, 'i').exec(rest)
    const closing = closingMatch ? closingMatch[0] : ''
    const body = closing ? rest.slice(0, rest.length - closing.length) : rest
    const content = tag === 'style' ? rewriteCssLinks(body, resolveLink) + closing : body + closing
    return rewriteTagLinks(opening, resolveLink) + content
  })
}

/**
 * Turn page-relative links ("../setup/index.html") into root-relative ones.
 * Client-side routers may change the address after load (VitePress drops the
 * trailing slash), which would make the browser resolve them one level off.
 * Only the served copy changes; files on disk keep links that work on file://.
 */
export function toRootRelativeLinks(html: string, urlPath: string): string {
  const page = new URL(urlPath, 'http://localhost')
  const baseHref = getBaseHref(html)
  const base = baseHref && URL.canParse(baseHref, page) ? new URL(baseHref, page) : page
  const resolveLink = (link: string): string => {
    if (!/^\.\.?\//.test(link)) return link
    try {
      const target = new URL(link, base)
      return target.pathname + target.search + target.hash
    } catch {
      return link
    }
  }
  // <base> itself is relative to the page, all other links to <base>
  const withBase = /^\.\.?\//.test(baseHref) ? replaceBaseHref(html, base.pathname) : html
  return rewriteRootLinks(withBase, resolveLink)
}

async function serveHtml(
  site: MirrorSite,
  req: IncomingMessage,
  res: ServerResponse,
  filePath: string
): Promise<void> {
  const inSite = relative(resolve(site.rootDir), resolve(filePath))
  const isOtherHost = site.outputDir && (inSite.startsWith('..') || isAbsolute(inSite))
  const path = isOtherHost ? relative(resolve(site.outputDir!), resolve(filePath)) : inSite
  const urlPath = `/${encodeUrlPath(path.split(sep).join('/'))}`
  const body = Buffer.from(toRootRelativeLinks(await readFile(filePath, 'utf-8'), urlPath), 'utf-8')
  res.writeHead(200, {
    'Content-Type': MIME_TYPES['.html'],
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  })
  res.end(req.method === 'HEAD' ? undefined : body)
}

async function serveFile(
  site: MirrorSite,
  req: IncomingMessage,
  res: ServerResponse,
  filePath: string,
  size: number
): Promise<void> {
  if (/\.html?$/i.test(filePath)) {
    await serveHtml(site, req, res, filePath)
    return
  }

  const headers: Record<string, string | number> = {
    'Content-Type': MIME_TYPES[extname(filePath).toLowerCase()] || 'application/octet-stream',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Accept-Ranges': 'bytes'
  }

  const range = parseRangeHeader(req.headers.range, size)
  if (range) {
    headers['Content-Range'] = `bytes ${range.start}-${range.end}/${size}`
    headers['Content-Length'] = range.end - range.start + 1
    res.writeHead(206, headers)
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    await streamFile(filePath, res, range)
    return
  }

  headers['Content-Length'] = size
  res.writeHead(200, headers)
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  await streamFile(filePath, res)
}

function sendText(res: ServerResponse, status: number, message: string): void {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' })
  res.end(message)
}

async function handleRequest(
  site: MirrorSite,
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' })
    res.end()
    return
  }

  let requestUrl: URL
  try {
    requestUrl = new URL(req.url || '/', 'http://127.0.0.1')
  } catch {
    sendText(res, 400, 'Bad Request')
    return
  }

  // Exact entry route: keeps query-hashed start pages working even though
  // their saved filename contains a hash of the query string.
  const target = requestUrl.pathname + requestUrl.search
  if (target === site.entryPath) {
    const info = await fileInfo(site.entryFile)
    if (info?.isFile) {
      await serveFile(site, req, res, site.entryFile, info.size)
    } else {
      sendText(res, 404, 'Not Found')
    }
    return
  }

  const pathname = decodePathname(requestUrl.pathname)
  if (pathname === null) {
    sendText(res, 400, 'Bad Request')
    return
  }

  const filePath = await resolveRequest(site, pathname)
  if (!filePath) {
    sendText(res, 403, 'Forbidden')
    return
  }

  const info = await fileInfo(filePath)
  if (info?.isDirectory) {
    if (!requestUrl.pathname.endsWith('/')) {
      res.writeHead(301, { Location: `${requestUrl.pathname}/${requestUrl.search}` })
      res.end()
      return
    }
    const index = await findIndexFile(filePath)
    if (!index) {
      sendText(res, 404, 'Not Found')
      return
    }
    const indexInfo = await fileInfo(index)
    await serveFile(site, req, res, index, indexInfo?.size ?? 0)
    return
  }
  if (info?.isFile) {
    await serveFile(site, req, res, filePath, info.size)
    return
  }

  // Clean URLs: /help/getting-started -> help/getting-started.html, and files
  // saved with the extension of their type: /avatar/1 -> avatar/1.png
  if (!requestUrl.pathname.endsWith('/')) {
    for (const suffix of ['.html', '.htm']) {
      const candidate = `${filePath}${suffix}`
      const candidateInfo = await fileInfo(candidate)
      if (candidateInfo?.isFile) {
        await serveFile(site, req, res, candidate, candidateInfo.size)
        return
      }
    }
    // Not for page visits: /app must not show app.js instead of the page.
    const isPageVisit = (req.headers.accept ?? '').includes('text/html')
    const name = `${basename(filePath)}.`
    const match = !isPageVisit && (await readdir(dirname(filePath)).catch(() => [])).find(
      (entry) => entry.startsWith(name) && !entry.slice(name.length).includes('.')
    )
    const matchPath = match ? join(dirname(filePath), match) : ''
    const matchInfo = match ? await fileInfo(matchPath) : null
    if (matchInfo?.isFile) {
      await serveFile(site, req, res, matchPath, matchInfo.size)
      return
    }
  }

  sendText(res, 404, 'Not Found')
}

/**
 * Start a loopback-only static server for a mirror. The returned URL opens
 * the project's entry page; the server stays available until close().
 */
export async function startMirrorServer(
  site: MirrorSite,
  options: MirrorServerOptions = {}
): Promise<MirrorServer> {
  const host = options.host ?? '127.0.0.1'
  // Only answer requests addressed to this loopback server. This blocks
  // DNS-rebinding pages that resolve their own hostname to 127.0.0.1.
  let allowedHosts = new Set<string>()
  const server = createServer((req, res) => {
    const hostHeader = (req.headers.host || '').toLowerCase()
    if (!allowedHosts.has(hostHeader)) {
      sendText(res, 403, 'Forbidden')
      return
    }
    handleRequest(site, req, res).catch(() => {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
      }
      if (!res.writableEnded) res.end('Internal Server Error')
    })
  })

  await new Promise<void>((resolveListen, rejectListen) => {
    const onError = (err: Error): void => rejectListen(err)
    server.once('error', onError)
    server.listen(options.port ?? 0, host, () => {
      server.off('error', onError)
      resolveListen()
    })
  })

  const address = server.address()
  const port = address && typeof address === 'object' ? address.port : (options.port ?? 0)
  allowedHosts = new Set([`${host}:${port}`, `localhost:${port}`, `[::1]:${port}`])
  return {
    port,
    url: `http://${host}:${port}${site.entryPath}`,
    close: () =>
      new Promise<void>((resolveClose) => {
        server.close(() => resolveClose())
        server.closeAllConnections?.()
      })
  }
}

/**
 * Keeps track of the loopback servers opened for projects so they can be
 * reused, closed when a project is deleted, and refreshed when a project's
 * mirror folder changes.
 */
export interface MirrorServerRegistry {
  /** Return the live server for this site, starting one if needed. */
  open(projectId: string, site: MirrorSite): Promise<MirrorServer>
  /** Close the server opened for `projectId` or for any project not in `aliveProjectIds`. */
  closeProjects(options: { projectId?: string; alive?: Iterable<string> }): Promise<void>
  /** Whether a server is open for this project. */
  has(projectId: string): boolean
  /** Close every open server. */
  closeAll(): Promise<void>
  /** Number of open servers (for tests). */
  size(): number
}

export function createMirrorServerRegistry(): MirrorServerRegistry {
  const servers = new Map<string, { key: string; server: MirrorServer }>()

  async function closeEntry(projectId: string): Promise<void> {
    const entry = servers.get(projectId)
    if (!entry) return
    servers.delete(projectId)
    await entry.server.close().catch(() => {})
  }

  // Serialize opens per project so a quick double click or a folder change
  // racing with an open never leaves two servers for the same project.
  const opening = new Map<string, Promise<MirrorServer>>()

  return {
    async open(projectId: string, site: MirrorSite): Promise<MirrorServer> {
      const key = `${site.rootDir}\n${site.entryPath}\n${site.entryFile}`
      const pending = opening.get(projectId)
      if (pending) {
        try {
          const result = await pending
          if (servers.get(projectId)?.key === key) return result
        } catch {
          /* previous open failed; retry below */
        }
      }
      const task = (async () => {
        const existing = servers.get(projectId)
        if (existing && existing.key === key) return existing.server
        // Folder changed (or first open): the old server must not keep serving
        // the previous folder.
        if (existing) await closeEntry(projectId)
        const server = await startMirrorServer(site)
        servers.set(projectId, { key, server })
        return server
      })()
      opening.set(projectId, task)
      try {
        return await task
      } finally {
        if (opening.get(projectId) === task) opening.delete(projectId)
      }
    },

    async closeProjects({ projectId, alive }): Promise<void> {
      const keep = alive ? new Set(alive) : null
      for (const id of Array.from(servers.keys())) {
        if (id === projectId || (keep && !keep.has(id))) await closeEntry(id)
      }
    },

    async closeAll(): Promise<void> {
      for (const projectId of Array.from(servers.keys())) await closeEntry(projectId)
    },

    has: (projectId: string): boolean => servers.has(projectId),

    size: () => servers.size
  }
}
