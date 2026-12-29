/* WebScoop CLI — download sites from the terminal without opening the app.
 *
 * Uses the exact same crawling engine as the desktop app (src/core/crawler),
 * with a lightweight JSON state store instead of SQLite so it runs under a
 * plain Node.js installation.
 *
 * Examples:
 *   npm run cli -- https://example.com                      # mirror site (depth 3)
 *   npm run cli -- https://example.com --single             # one page + its assets
 *   npm run cli -- https://example.com --js                 # render JavaScript (SPA)
 *   npm run cli -- https://example.com --js --ajax          # also snapshot AJAX/API responses (offline replay)
 *   npm run cli -- https://example.com --warc               # also save a WARC archive next to the output folder
 *   npm run cli -- https://example.com --js --no-sandbox    # only if Chromium cannot start with sandbox
 *   npm run cli -- https://example.com -o D:\mirrors\ex -d 5 -c 8
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { KnownUrl, UrlStatus } from '../src/core/state-manager'
import { basename, join, resolve } from 'node:path'
import { Crawler } from '../src/core/crawler'
import { JsRenderer } from '../src/core/renderer'
import type { CrawlProject, CrawlStats, SavedFile } from '../src/core/types'
import type { UrlStatusRow } from './cli-types'

interface CliOptions {
  url: string
  out: string
  depth: number
  maxPages: number
  concurrency: number
  delay: number
  speedLimit: number
  userAgent?: string
  timeout: number
  retries: number
  domain: 'same-host' | 'same-domain' | 'any'
  includeExt: string[]
  excludeExt: string[]
  jsRendering: boolean
  captureAjax: boolean
  chromiumPath?: string
  noSandbox: boolean
  ignoreRobots: boolean
  single: boolean
  sitemap: boolean
  warc: boolean
}

/** Longer waits overflow the timer, which then does not wait at all. */
const MAX_TIMER_MS = 2 ** 31 - 1

const USAGE = `Usage: npm run cli -- <url> [options]

Options:
  -o, --out <dir>          Output directory (default: ./webscoop-output/<host>,
                           with the port when the address has one)
  -d, --depth <n>          Max link depth (default: 3, 0 = unlimited)
  -p, --max-pages <n>      Max pages to download (default: 0 = unlimited)
  -c, --concurrency <n>    Parallel downloads (default: 4)
      --delay <ms>         Delay between requests (default: 150)
      --speed-limit <kbps> Global download speed limit (0 = unlimited)
  -u, --user-agent <str>   Custom User-Agent
      --timeout <s>        Request timeout in seconds (default: 30)
      --retries <n>        Retry count per request (default: 3)
      --domain <mode>      same-host | same-domain | any (default: same-host)
      --include-ext <list> Only save these extensions (.html,.png,...)
      --exclude-ext <list> Never save these extensions
      --js                 Render pages with headless Chrome/Chromium
      --ajax               Snapshot successful (2xx) JSON/text XHR/fetch responses
                           as static files and replay them in the saved page offline
                           (first response per URL; only with --js)
      --chromium-path <p>  Explicit browser executable for --js
      --no-sandbox         Disable Chromium's sandbox (only for root/Docker or
                           restricted Linux setups where it cannot start)
      --ignore-robots      Do not respect robots.txt (default: respect)
      --single             Single page mode: start page + assets only
      --sitemap            Also save the pages listed in the site's sitemap; they
                           count as depth 1 (not with --single)
      --warc               Also save a WARC 1.1 archive (.warc.gz) next to the
                           output folder for archive tools such as ReplayWeb.page
  -h, --help               Show this help

Resume: re-running with the same output directory continues where the
previous crawl stopped (state is kept in <out>/.webscoop-state.json).`

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    url: '',
    out: '',
    depth: 3,
    maxPages: 0,
    concurrency: 4,
    delay: 150,
    speedLimit: 0,
    timeout: 30,
    retries: 3,
    domain: 'same-host',
    includeExt: [],
    excludeExt: [],
    jsRendering: false,
    captureAjax: false,
    noSandbox: false,
    ignoreRobots: false,
    single: false,
    sitemap: false,
    warc: false
  }

  const list = (value: string): string[] =>
    value
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
      .map((s) => (s.startsWith('.') ? s : '.' + s))

  for (let i = 0; i < argv.length; i++) {
    // --depth=2 is the same as --depth 2
    const [, arg, inlineValue] = /^(--[^=]+)=([\s\S]*)$/.exec(argv[i]) ?? [null, argv[i]]
    let inlineUsed = false
    const next = (): string => {
      inlineUsed = true
      const value = inlineValue ?? argv[i + 1]
      // "-o --single" is a forgotten folder, not a folder named --single
      if (!value?.trim() || (inlineValue === undefined && /^-\D/.test(value))) {
        console.error(`Error: ${arg} needs a value`)
        process.exit(1)
      }
      if (inlineValue === undefined) i++
      return value
    }
    const number = (min = 0, max = Number.MAX_SAFE_INTEGER): number => {
      const raw = next()
      const value = Number(raw)
      if (Number.isFinite(value) && value >= min && value <= max) return value
      const range = max < Number.MAX_SAFE_INTEGER ? `between ${min} and ${max}` : `of at least ${min}`
      console.error(`Error: ${arg} needs a number ${range}, got "${raw}"`)
      process.exit(1)
    }

    switch (arg) {
      case '-h':
      case '--help':
        console.log(USAGE)
        process.exit(0)
      // falls through — process.exit above ends execution
      case '-o':
      case '--out':
        opts.out = next()
        break
      case '-d':
      case '--depth':
        opts.depth = number()
        break
      case '-p':
      case '--max-pages':
        opts.maxPages = number()
        break
      case '-c':
      case '--concurrency':
        opts.concurrency = Math.floor(number(1))
        break
      case '--delay':
        opts.delay = number(0, MAX_TIMER_MS)
        break
      case '--speed-limit':
        opts.speedLimit = number()
        break
      case '-u':
      case '--user-agent':
        opts.userAgent = next()
        break
      case '--timeout':
        opts.timeout = number(1, Math.floor(MAX_TIMER_MS / 1000))
        break
      case '--retries':
        opts.retries = number()
        break
      case '--domain':
        opts.domain = next() as CliOptions['domain']
        if (!['same-host', 'same-domain', 'any'].includes(opts.domain)) {
          console.error(`Error: --domain must be same-host, same-domain or any, got "${opts.domain}"`)
          process.exit(1)
        }
        break
      case '--include-ext':
        opts.includeExt = list(next())
        break
      case '--exclude-ext':
        opts.excludeExt = list(next())
        break
      case '--js':
        opts.jsRendering = true
        break
      case '--ajax':
        opts.captureAjax = true
        break
      case '--chromium-path':
        opts.chromiumPath = next()
        break
      case '--no-sandbox':
        opts.noSandbox = true
        break
      case '--ignore-robots':
        opts.ignoreRobots = true
        break
      case '--single':
        opts.single = true
        break
      case '--sitemap':
        opts.sitemap = true
        break
      case '--warc':
        opts.warc = true
        break
      default:
        if (!arg.startsWith('-') && !opts.url) {
          opts.url = arg
        } else {
          console.error(`Unknown option: ${arg}`)
          console.error(USAGE)
          process.exit(1)
        }
    }
    if (inlineValue !== undefined && !inlineUsed) {
      console.error(`Error: ${arg} does not take a value`)
      process.exit(1)
    }
  }

  return opts
}

/** Minimal persistent state store (duck-typed replacement for SQLite StateManager). */
class JsonStateStore {
  private file: string
  private rows = new Map<string, UrlStatusRow>()
  private flushTimer: NodeJS.Timeout | null = null
  lastStats: Record<string, unknown> | null = null

  constructor(stateFile: string) {
    this.file = stateFile
    try {
      if (existsSync(stateFile)) {
        const raw = JSON.parse(readFileSync(stateFile, 'utf-8')) as Array<
          [string, UrlStatusRow]
        >
        this.rows = new Map(raw)
      }
    } catch {
      this.rows = new Map()
    }
  }

  hasUrl(_projectId: string, url: string): boolean {
    return this.rows.has(url)
  }

  getPendingUrls(): KnownUrl[] {
    return this.getUrlsByStatus('', 'pending')
  }

  getUrlsByStatus(_projectId: string, status: UrlStatus): KnownUrl[] {
    return [...this.rows.entries()]
      .filter(([, r]) => r.status === status)
      .map(([url, r]) => ({
        url,
        parentUrl: r.parentUrl,
        depth: r.depth,
        pageDepth: r.pageDepth ?? r.depth
      }))
  }

  setFinalUrl(_projectId: string, url: string, finalUrl: string | null): void {
    const row = this.rows.get(url)
    if (!row) return
    row.finalUrl = finalUrl ?? undefined
    this.scheduleFlush()
  }

  getFinalUrls(): Array<{ url: string; finalUrl: string }> {
    return [...this.rows.entries()].flatMap(([url, r]) =>
      r.finalUrl ? [{ url, finalUrl: r.finalUrl }] : []
    )
  }

  getCompletedUrls(): string[] {
    return [...this.rows.entries()]
      .filter(([, r]) => r.status === 'completed')
      .map(([url]) => url)
  }

  getSavedFiles(): SavedFile[] {
    const files: SavedFile[] = []
    for (const [url, r] of this.rows) {
      if (r.status !== 'completed' || !r.localPath) continue
      files.push({
        url,
        localPath: r.localPath,
        contentType: r.contentType ?? null,
        rewritten: r.rewritten === true
      })
    }
    return files
  }

  markUrlRewritten(_projectId: string, url: string): void {
    const row = this.rows.get(url)
    if (!row) return
    row.rewritten = true
    this.scheduleFlush()
  }

  setUrlPageCharset(_projectId: string, url: string, charset: string | null): void {
    const row = this.rows.get(url)
    if (!row) return
    if (charset) row.pageCharset = charset
    else delete row.pageCharset
    this.scheduleFlush()
  }

  getUrlCharsets(): Map<string, string> {
    const charsets = new Map<string, string>()
    for (const [url, row] of this.rows) {
      if (row.pageCharset) charsets.set(url, row.pageCharset)
    }
    return charsets
  }

  clearProjectUrls(): void {
    this.rows.clear()
    this.flush()
  }

  addUrl(
    _projectId: string,
    url: string,
    parentUrl: string | null,
    depth: number,
    pageDepth = depth
  ): boolean {
    if (this.rows.has(url)) return false
    this.rows.set(url, { status: 'pending', parentUrl, depth, pageDepth })
    this.scheduleFlush()
    return true
  }

  updateUrlStatus(
    _projectId: string,
    url: string,
    status: string,
    localPath?: string,
    contentType?: string,
    _size?: number,
    error?: string
  ): void {
    const row = this.rows.get(url)
    if (row) {
      row.status = status
      row.error = error
      row.localPath = localPath
      row.contentType = contentType
      row.rewritten = false
    } else {
      this.rows.set(url, { status, parentUrl: null, depth: 0, error, localPath, contentType })
    }
    this.scheduleFlush()
  }

  updateProject(_projectId: string, updates: { stats?: Record<string, unknown> }): void {
    // The crawler pushes its live stats here on every status change.
    if (updates?.stats) this.lastStats = updates.stats
  }

  close(): void {
    this.flushNow()
  }

  failed(): Array<[string, UrlStatusRow]> {
    return [...this.rows.entries()].filter(([, r]) => r.status === 'failed')
  }

  private scheduleFlush(): void {
    if (this.flushTimer) return
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null
      this.flushNow()
    }, 500)
    this.flushTimer.unref?.()
  }

  private flush(): void {
    this.flushNow()
  }

  private flushNow(): void {
    try {
      // Ctrl+C in the middle of writing must not destroy the saved state
      writeFileSync(`${this.file}.tmp`, JSON.stringify([...this.rows.entries()], null, 1))
      renameSync(`${this.file}.tmp`, this.file)
    } catch { /* best-effort */ }
  }
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2))

  if (!opts.url) {
    console.error('Error: target URL is required\n')
    console.error(USAGE)
    process.exit(1)
  }
  if (!/^[a-z][a-z\d+.-]*:\/\//i.test(opts.url)) opts.url = `https://${opts.url}`
  let parsedUrl: URL
  try {
    parsedUrl = new URL(opts.url)
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) throw new Error('protocol')
  } catch {
    console.error(`Error: invalid URL "${opts.url}" (must be http/https)`)
    process.exit(1)
  }

  if (!opts.out) {
    // localhost:3000 and localhost:4000 are different sites
    opts.out = join('webscoop-output', parsedUrl.host.replace(/:(?=\d+$)/, '_').replace(/[[\]:]/g, '_'))
  }
  opts.out = resolve(opts.out)

  if (opts.single) {
    // One page plus its direct assets.
    opts.depth = Math.min(opts.depth === 0 ? 1 : opts.depth, 1)
    opts.maxPages = 1
  }

  if (opts.chromiumPath && !existsSync(opts.chromiumPath)) {
    console.error(`Error: no browser found at "${opts.chromiumPath}" (--chromium-path)`)
    process.exit(1)
  }

  mkdirSync(opts.out, { recursive: true })

  let chromiumPath = ''
  if (opts.jsRendering) {
    chromiumPath = opts.chromiumPath || (await JsRenderer.findChromiumPath())
    if (!chromiumPath) {
      console.error('Error: no Chrome/Chromium found for --js. Install Chrome or pass --chromium-path.')
      process.exit(1)
    }
    console.log(`JS rendering enabled (${basename(chromiumPath)})`)
  }

  const now = new Date().toISOString()
  const project: CrawlProject = {
    id: 'cli',
    name: basename(opts.out),
    url: opts.url,
    outputDir: opts.out,
    status: 'idle',
    config: {
      maxDepth: opts.depth,
      maxPages: opts.maxPages,
      maxFileSize: 100 * 1024 * 1024,
      concurrency: opts.concurrency,
      requestDelay: opts.delay,
      downloadSpeedLimit: opts.speedLimit,
      timeout: opts.timeout * 1000,
      userAgent: opts.userAgent || 'WebScoop-CLI/1.0',
      respectRobotsTxt: !opts.ignoreRobots,
      useSitemap: opts.sitemap,
      enableJsRendering: opts.jsRendering,
      jsRenderWaitTime: 3000,
      captureAjax: opts.jsRendering && opts.captureAjax,
      exportWarc: opts.warc,
      chromiumNoSandbox: opts.noSandbox,
      ...(chromiumPath ? { chromiumPath } : {}),
      domainRestriction: opts.domain,
      maxExternalDepth: 1,
      maxExternalPages: 25,
      filters: {
        includePatterns: [],
        excludePatterns: [],
        includeExtensions: opts.includeExt,
        excludeExtensions: opts.excludeExt,
        includeMimeTypes: [],
        excludeMimeTypes: []
      },
      retries: opts.retries,
      retryDelay: 1000
    },
    stats: {} as CrawlStats,
    createdAt: now,
    updatedAt: now
  }

  const store = new JsonStateStore(join(opts.out, '.webscoop-state.json'))
  const crawler = new Crawler(project, store as never)

  let lastLine = 0
  crawler.on('log', (entry: { level: string; message: string }) => {
    if (entry.level === 'error') console.error(`[error] ${entry.message}`)
    else if (entry.level === 'warn') console.warn(`[warn] ${entry.message}`)
    else console.log(`[info] ${entry.message}`)
  })

  crawler.on('crawl-event', (event: { type: string; data: unknown }) => {
    const data = event.data as Record<string, unknown> | null
    if (event.type !== 'stats-update' || !data || !('downloadedUrls' in data)) return
    const nowMs = Date.now()
    if (nowMs - lastLine < 2000) return
    lastLine = nowMs
    const s = event.data as CrawlStats
    process.stdout.write(
      `\r... downloaded=${s.downloadedUrls} failed=${s.failedUrls} skipped=${s.skippedUrls} known=${s.totalUrls}   `
    )
  })

  console.log(`Target : ${opts.url}`)
  console.log(`Output : ${opts.out}`)
  if (opts.captureAjax && !opts.jsRendering) {
    console.warn('Warning: --ajax requires --js; AJAX capture is disabled.')
  }
  if (opts.noSandbox) {
    console.warn('Warning: Chromium sandbox is disabled (--no-sandbox).')
  }
  console.log(`Mode   : ${opts.single ? 'single page' : `mirror (depth ${opts.depth || 'unlimited'})`}${opts.jsRendering ? ' + JS rendering' : ''}${opts.jsRendering && opts.captureAjax ? ' + AJAX snapshots' : ''}${opts.warc ? ' + WARC archive' : ''}`)

  const startedAt = Date.now()
  await crawler.start()
  store.close()

  const stats = (store.lastStats ?? {}) as unknown as CrawlStats
  const seconds = ((Date.now() - startedAt) / 1000).toFixed(1)
  process.stdout.write('\n')
  console.log('──────────────────────────────')
  console.log(`Downloaded : ${stats.downloadedUrls} files / ${formatBytes(stats.totalBytes)} in ${seconds}s`)
  console.log(`HTML pages : ${stats.byType?.html?.count ?? 0}`)
  console.log(`Failed     : ${stats.failedUrls}   Skipped: ${stats.skippedUrls}`)
  if (opts.warc) {
    const warc = crawler.getWarcResult()
    if (warc?.status === 'saved') {
      console.log(`WARC       : ${warc.path} (${formatBytes(warc.bytes)})`)
    } else if (warc?.status === 'failed') {
      const partial =
        warc.responses > 0
          ? ` (partial archive: ${warc.path}, ${warc.responses} responses, ${formatBytes(warc.bytes)})`
          : ''
      console.log(`WARC       : failed${partial} — ${warc.error}`)
    } else if (warc?.status === 'empty') {
      console.log('WARC       : not created (no files were captured)')
    } else {
      console.log('WARC       : not created')
    }
  }

  const failures = store.failed()
  if (failures.length > 0) {
    console.log('Failed URLs (first 10):')
    for (const [url, row] of failures.slice(0, 10)) {
      console.log(`  ${url} — ${row.error ?? 'unknown'}`)
    }
    if (failures.length > 10) console.log(`  ... ${failures.length - 10} more`)
    process.exitCode = 2
  }
}

function formatBytes(bytes = 0): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`
}

main().catch((err) => {
  console.error('Crawl failed:', err instanceof Error ? err.message : err)
  process.exit(1)
})
