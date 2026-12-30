import { EventEmitter } from 'node:events'
import { basename, dirname, extname, join } from 'node:path'
import { existsSync } from 'node:fs'
import { mkdir, unlink, writeFile } from 'node:fs/promises'
import type {
  CrawlProject,
  CrawlConfig,
  CrawlStats,
  DownloadResult,
  DiscoveredUrl,
  QueueItem,
  ResourceType,
  LogEntry
} from './types'
import { defaultStats } from './types'
import { UrlQueue } from './queue'
import { Downloader, getAuthCookies, siteAddresses } from './downloader'
import { FilterEngine, guessResourceType } from './filters'
import { collectSitemapPages } from './sitemap'
import { FileStorage, isOldPageFile } from './storage'
import { StateManager } from './state-manager'
import { RobotsParser } from './robots'
import { JsRenderer, type CapturedApiResponse, type RenderResult } from './renderer'
import { injectAjaxBridge, type AjaxBridgeEntry } from './ajax-bridge'
import { inlineHtmlModuleScripts, type LocalModule } from './module-inliner'
import { parseHtml } from './parser/html-parser'
import { parseCss } from './parser/css-parser'
import { parseJs } from './parser/js-parser'
import { parseSvg } from './parser/svg-parser'
import {
  urlToFilePath,
  urlToApiFilePath,
  resolveLocalBase,
  rewriteHtml,
  rewriteCss
} from './url-rewriter'
import { inheritedCharset, normalizeDecodedHtml, normalizeTextEncoding, pageCharset } from './text-encoding'
import { imagePlaceholderPath, IMAGE_PLACEHOLDER_SVG } from './image-placeholder'
import {
  WarcWriter,
  getWarcPath,
  type WarcCloseResult,
  type WarcFileResponseInput,
  type WarcResponseInput
} from './warc-writer'

export interface WarcExportResult {
  status: 'saved' | 'empty' | 'failed'
  path: string
  responses: number
  bytes: number
  error?: string
}

export class Crawler extends EventEmitter {
  private project: CrawlProject
  private config: CrawlConfig
  private queue: UrlQueue
  private downloader: Downloader
  private filter: FilterEngine
  private storage: FileStorage
  private stateManager: StateManager
  /** robots.txt per origin, read when its first address is due. */
  private robots = new Map<string, Promise<RobotsParser>>()
  private renderer: JsRenderer | null = null
  private stats: CrawlStats
  private paused = false
  private cancelled = false
  private processing = false
  private activeCount = 0
  /** url -> content-type of saved files (tiny; used for post-processing) */
  private savedContentTypes = new Map<string, string>()
  /** Files from an earlier run whose links were already rewritten. */
  private alreadyRewritten = new Set<string>()
  /** url -> address it redirected to; relative links resolve against that. */
  private finalUrls = new Map<string, string>()
  /** Encodings of the pages, for their scripts and styles. */
  private pageCharsets = new Map<string, string>()
  /** Addresses that no page mentions (/favicon.ico); they may be missing. */
  private guessedUrls = new Set<string>()
  private activeDownloads = new Map<string, { downloaded: number; total: number }>()
  private externalPagesQueued = 0
  /** Files of earlier runs found on disk, by url. */
  private savedFiles = new Map<string, { type: ResourceType; bytes: number }>()
  /** Those that this run left as they are; reported in stats.kept. */
  private keptUrls = new Set<string>()
  private pausedAt = 0
  /** Time spent paused; not part of the duration. */
  private pausedMs = 0
  /** Pages saved (or being saved) in this run; enforces maxPages exactly. */
  private pagesSaved = 0
  /** Captured AJAX snapshots newly written to disk during this crawl. */
  private ajaxSnapshotsSaved = 0
  /** Captured XHR/fetch responses that were not saved, by reason. */
  private ajaxSkipped = { non2xx: 0, nonText: 0, duplicate: 0 }
  /** Optional WARC archive writer (only when config.exportWarc is enabled). */
  private warc: WarcWriter | null = null
  /** First WARC failure of this run (open or write); the mirror keeps going. */
  private warcError: string | null = null
  /** Final outcome of the optional WARC export for the last crawl run. */
  private warcResult: WarcExportResult | null = null

  constructor(project: CrawlProject, stateManager: StateManager) {
    super()
    this.project = project
    this.config = project.config
    this.stateManager = stateManager
    this.queue = new UrlQueue()
    this.downloader = new Downloader(this.config)
    this.downloader.setOriginHost(project.url)
    this.filter = new FilterEngine(
      this.config.filters,
      this.config.maxDepth,
      this.config.maxFileSize,
      this.config.domainRestriction,
      project.url,
      this.config.maxExternalDepth ?? 0,
      this.config.allowedAssetDomains ?? []
    )
    this.storage = new FileStorage(project.outputDir)
    this.stats = { ...defaultStats() }

    // Forward downloader events and keep active slot state for UI
    this.downloader.on('download-start', (data: { url: string }) => {
      this.activeDownloads.set(data.url, { downloaded: 0, total: 0 })
      this.emitActiveDownloads()
    })

    this.downloader.on('download-progress', (data: { url: string; downloaded: number; total: number }) => {
      this.activeDownloads.set(data.url, {
        downloaded: data.downloaded || 0,
        total: data.total || 0
      })
      this.emitEvent('download-progress', data)
      this.emitActiveDownloads()
    })

    this.downloader.on('download-complete', (data: { url: string }) => {
      this.activeDownloads.delete(data.url)
      this.emitActiveDownloads()
    })

    this.downloader.on('download-error', (data: { url: string }) => {
      this.activeDownloads.delete(data.url)
      this.emitActiveDownloads()
    })
  }

  async start(): Promise<void> {
    if (this.processing) return
    this.processing = true
    try {
      await this.run()
    } catch (err) {
      // For example a full disk: do not stay "crawling" forever.
      this.log('error', `Crawl stopped: ${errorMessage(err)}`)
      this.updateStatus('error')
      this.emitEvent('crawl-error', this.stats)
      throw err
    } finally {
      this.processing = false
      await this.renderer?.close()
    }
  }

  private async run(): Promise<void> {
    this.cancelled = false
    this.paused = false
    this.warc = null
    this.warcError = null
    this.warcResult = null
    this.stats.startTime = new Date().toISOString()

    this.log('info', `Starting crawl: ${this.project.url}`)
    this.updateStatus('crawling')

    // Initialize JS renderer if needed
    if (this.config.enableJsRendering) {
      try {
        this.renderer = new JsRenderer()
        await this.renderer.launch(this.config, this.project.url)
        this.log('info', 'JS renderer initialized')
        if (this.config.chromiumNoSandbox === true) {
          this.log('warn', 'Chromium sandbox is disabled by settings.')
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        this.log('warn', `JS renderer failed to start: ${message}. Falling back to static crawling.`)
        this.renderer = null
      }
    }

    // Fetch robots.txt
    if (this.config.respectRobotsTxt) {
      await this.robotsFor(this.project.url)
    }

    // Check for resume state
    // The state belongs to another site when the project's address was changed.
    const address = new URL(this.project.url).href
    const sameSite = [this.project.url, address, address.replace(/\/$/, '')].some((url) =>
      this.stateManager.hasUrl(this.project.id, url)
    )
    const pendingUrls = sameSite ? this.stateManager.getPendingUrls(this.project.id) : []
    const completedUrls = sameSite ? this.stateManager.getCompletedUrls(this.project.id) : []
    const incremental = this.project.schedule?.incrementalOnly === true
    this.finalUrls.clear()
    this.pageCharsets.clear()
    if (pendingUrls.length > 0 || incremental) {
      for (const { url, finalUrl } of this.stateManager.getFinalUrls(this.project.id)) {
        this.finalUrls.set(url, finalUrl)
      }
    }

    if (pendingUrls.length > 0 || (incremental && completedUrls.length > 0)) {
      // Pages of other sites found earlier count for their limit. Links to
      // pages are the entries whose two depths are the same.
      this.externalPagesQueued = (['pending', 'completed', 'failed', 'skipped'] as const)
        .flatMap((status) => this.stateManager.getUrlsByStatus(this.project.id, status))
        .filter((known) => known.depth === known.pageDepth && this.filter.isExternal(known.url)).length
    }

    if (pendingUrls.length > 0) {
      this.log('info', `Resuming: ${pendingUrls.length} pending URLs`)
      this.restoreSavedFiles()
      // Pages saved before the interruption count for the page limit.
      this.pagesSaved = this.savedHtmlPageCount()
      const present = completedUrls.filter((url) => this.storage.isRestored(url))
      this.queue.markSeen(present)
      for (const url of present) this.setKept(url, true)
      // Files that are gone (deleted, or the project got a new folder) are
      // downloaded again.
      const missing = this.stateManager
        .getUrlsByStatus(this.project.id, 'completed')
        .filter(({ url }) => !this.storage.isRestored(url))
      for (const pu of [...pendingUrls, ...missing]) {
        this.queue.enqueue({
          url: pu.url,
          parentUrl: pu.parentUrl,
          depth: pu.depth,
          pageDepth: pu.pageDepth,
          priority: 0,
          // Type is not persisted; re-guess from the URL so assets keep
          // asset semantics (depth/renderer/limit handling) after resume.
          type: guessResourceType(pu.url),
          retries: 0
        })
      }
    } else if (incremental && completedUrls.length > 0) {
      // Incremental update: re-visit every known URL with conditional
      // requests (If-None-Match / If-Modified-Since). Unchanged files come
      // back as 304 and are skipped; new links are discovered from pages.
      this.log('info', `Incremental update: checking ${completedUrls.length} known URLs for changes`)
      this.restoreSavedFiles()
      // Pages in the restored copy already count for the page limit; only new
      // pages can add to it. Existing pages are still checked for changes.
      this.pagesSaved = this.savedHtmlPageCount()
      this.queue.enqueue({
        url: this.project.url,
        parentUrl: null,
        depth: 0,
        priority: 0,
        type: 'html',
        retries: 0
      })
      // Keep the depth each URL was found at, or every run would reach deeper.
      // Failed ones are tried again: an unchanged page does not list its links.
      const known = (['completed', 'failed'] as const).flatMap((status) =>
        this.stateManager.getUrlsByStatus(this.project.id, status)
      )
      for (const { url, parentUrl, depth, pageDepth } of known) {
        this.queue.enqueue({
          url,
          parentUrl,
          depth,
          pageDepth,
          priority: 0,
          type: guessResourceType(url),
          retries: 0
        })
      }
      this.enqueueNewlyAllowedFiles()
    } else {
      // Fresh start
      this.stateManager.clearProjectUrls(this.project.id)
      this.queue.enqueue({
        url: this.project.url,
        parentUrl: null,
        depth: 0,
        priority: 0,
        type: 'html',
        retries: 0
      })
      this.stateManager.addUrl(this.project.id, this.project.url, null, 0)
    }
    // Links found later are added on top; without the initial ones a resumed
    // crawl would show 100% from its first file on.
    this.stats.totalUrls = this.queue.size

    // Auth cookies
    const cookies = getAuthCookies(this.config)
    if (cookies) {
      for (const address of siteAddresses(this.project.url)) this.downloader.setCookies(address, cookies)
    }

    // Optional WARC export: alongside the normal offline mirror. Resumed and
    // incremental crawls append to the existing archive; a fresh crawl starts
    // a new archive.
    if (this.config.exportWarc) {
      await this.openWarc(pendingUrls.length > 0 || (incremental && completedUrls.length > 0))
    }

    try {
      // Normally read after the start page. A resumed run may be past that, and
      // the interruption may have come before all pages were added.
      if (pendingUrls.length > 0 && !this.queue.getQueuedUrls().includes(this.project.url)) {
        await this.addSitemapPages()
      }

      // Process queue
      await this.processQueue()

      // Post-processing: rewrite URLs in all HTML and CSS files
      if (!this.cancelled) {
        await this.rewriteAllUrls()
      }
    } finally {
      // Always close the archive, even when the crawl throws part-way.
      await this.finalizeWarc()
    }

    if (!this.cancelled && this.hasOnlyFailures()) {
      const to = await this.downloader.findHttpFallback(this.project.url)
      if (to && !this.cancelled) this.stats.httpFallback = { from: this.project.url, to }
    }

    this.stats.endTime = new Date().toISOString()
    this.stats.duration = this.activeTime()

    if (this.cancelled) {
      this.updateStatus('idle')
      this.log('info', 'Crawl cancelled')
    } else if (this.hasOnlyFailures()) {
      this.updateStatus('error')
      this.log('error', 'Crawl completed with all failures')
      if (this.stats.httpFallback) {
        this.log(
          'warn',
          `No secure connection (https) to this site, but it answers at ${this.stats.httpFallback.to}. ` +
            'To download it anyway, use that address. http is not secure: others can read or change the data.'
        )
      }
    } else {
      this.updateStatus('completed')
      this.log('info', `Crawl completed: ${this.stats.downloadedUrls} files, ${formatBytes(this.stats.totalBytes)}`)
    }

    if (!this.cancelled) {
      const renderFailures = this.stats.renderFailures ?? 0
      if (renderFailures > 0) {
        this.log('warn', `JS rendering failed for ${renderFailures} page(s); they were saved as static downloads.`)
      }
      if (this.config.captureAjax) {
        const skipped =
          this.ajaxSkipped.non2xx + this.ajaxSkipped.nonText + this.ajaxSkipped.duplicate
        if (this.ajaxSnapshotsSaved > 0 || skipped > 0) {
          this.log(
            'info',
            `AJAX snapshots: ${this.ajaxSnapshotsSaved} saved, ${skipped} skipped ` +
              `(non-2xx: ${this.ajaxSkipped.non2xx}, non-text: ${this.ajaxSkipped.nonText}, duplicate: ${this.ajaxSkipped.duplicate})`
          )
        }
      }
    }

    this.activeDownloads.clear()
    this.emitActiveDownloads()

    this.emitEvent('crawl-complete', this.stats)
  }

  private hasOnlyFailures(): boolean {
    const { failedUrls, downloadedUrls, unchangedUrls } = this.stats
    return failedUrls > 0 && downloadedUrls === 0 && !unchangedUrls
  }

  /** Milliseconds since the start, without pauses. */
  private activeTime(): number {
    if (!this.stats.startTime) return 0
    const now = this.pausedAt || Date.now()
    return Math.max(0, now - Date.parse(this.stats.startTime) - this.pausedMs)
  }

  private endPause(): void {
    if (this.pausedAt) this.pausedMs += Date.now() - this.pausedAt
    this.pausedAt = 0
  }

  pause(): void {
    this.paused = true
    this.pausedAt ||= Date.now()
    this.downloader.pause()
    this.updateStatus('paused')
    this.log('info', 'Crawl paused')
    this.emitEvent('crawl-paused', null)
  }

  resume(): void {
    this.paused = false
    this.endPause()
    this.downloader.resume()
    this.updateStatus('crawling')
    this.log('info', 'Crawl resumed')
    this.emitEvent('crawl-resumed', null)
    if (!this.processing) {
      this.processing = true
      this.processQueue().then(() => {
        this.processing = false
      })
    }
  }

  cancel(): void {
    this.cancelled = true
    this.paused = false
    this.endPause()
    this.downloader.cancel()
    void this.renderer?.close() // ends page renders that are still running
    this.log('info', 'Crawl cancellation requested')
  }

  isCancelled(): boolean {
    return this.cancelled
  }

  setConcurrency(concurrency: number): void {
    this.downloader.setConcurrency(concurrency)
    this.config.concurrency = concurrency
    this.log('info', `Concurrency changed to ${concurrency}`)
  }

  setRequestDelay(delayMs: number): void {
    this.downloader.setRequestDelay(delayMs)
    this.config.requestDelay = Math.max(0, Math.round(delayMs || 0))
    this.log('info', `Request delay changed to ${this.config.requestDelay}ms`)
  }

  setDownloadSpeedLimit(kbps: number): void {
    this.downloader.setDownloadSpeedLimit(kbps)
    this.config.downloadSpeedLimit = Math.max(0, Math.round(kbps || 0))
    this.log('info', `Download speed limit changed to ${this.config.downloadSpeedLimit}KB/s`)
  }

  getStats(): CrawlStats {
    return {
      ...this.stats,
      duration: this.stats.endTime ? this.stats.duration : this.activeTime(),
      currentUrl: this.stats.currentUrl,
      downloadSpeed: this.downloader.speed
    }
  }

  isPaused(): boolean {
    return this.paused
  }

  getOutputDir(): string {
    return this.project.outputDir
  }

  /** Outcome of the optional WARC export for the last run (null when disabled). */
  getWarcResult(): WarcExportResult | null {
    return this.warcResult
  }

  /* ---- Private methods ---- */

  /**
   * Load the URL -> file mappings of earlier runs. Without them, a resumed or
   * incremental crawl cannot link to files it does not download again.
   */
  private restoreSavedFiles(): void {
    const charsets = this.stateManager.getUrlCharsets(this.project.id)
    for (const file of this.stateManager.getSavedFiles(this.project.id)) {
      if (!existsSync(join(this.storage.root, file.localPath))) continue
      if (isOldPageFile(file.localPath, file.contentType ?? '')) continue // download again
      this.storage.restore(file.url, file.localPath)
      if (file.contentType) this.savedContentTypes.set(file.url, file.contentType)
      const charset = charsets.get(file.url)
      if (charset) this.pageCharsets.set(file.url, charset)
      this.savedFiles.set(file.url, {
        type: guessResourceType(file.url, file.contentType ?? ''),
        bytes: file.size ?? 0
      })
      if (file.rewritten) this.alreadyRewritten.add(file.url)
    }
  }

  /**
   * Files that an earlier run left out because of their domain, but that the
   * list of allowed CDN domains names now. Unchanged pages do not list them.
   */
  private enqueueNewlyAllowedFiles(): void {
    for (const item of this.stateManager.getUrlsByStatus(this.project.id, 'skipped')) {
      const { url, parentUrl, depth, pageDepth } = item
      // Links to pages are the entries whose two depths are the same
      if (depth === pageDepth || !URL.canParse(url)) continue
      if (!this.filter.isAssetDomainAllowed(new URL(url).hostname)) continue
      if (!this.filter.shouldCrawl(url, depth, false, true)) continue
      const type = guessResourceType(url)
      this.queue.enqueue({
        url,
        parentUrl,
        depth,
        pageDepth,
        priority: 0,
        type: type === 'html' ? 'other' : type,
        retries: 0
      })
    }
  }

  /** Number of restored files that are HTML pages. */
  private savedHtmlPageCount(): number {
    return [...this.savedContentTypes.values()].filter((mime) => mime.toLowerCase().includes('html')).length
  }

  /** True when the URL is an HTML page saved by an earlier run. */
  private isSavedHtmlPage(url: string): boolean {
    return this.storage.isRestored(url) && !!this.savedContentTypes.get(url)?.toLowerCase().includes('html')
  }

  /** Count a file of an earlier run as part of the copy, or no longer. */
  private setKept(url: string, isKept: boolean): void {
    const file = this.savedFiles.get(url)
    if (!file || this.keptUrls.has(url) === isKept) return
    if (isKept) this.keptUrls.add(url)
    else this.keptUrls.delete(url)
    const sign = isKept ? 1 : -1
    const { count, bytes } = this.stats.kept?.[file.type] ?? { count: 0, bytes: 0 }
    this.stats.kept = {
      ...this.stats.kept,
      [file.type]: { count: count + sign, bytes: bytes + sign * file.bytes }
    }
  }

  private async processQueue(): Promise<void> {
    const promises: Promise<void>[] = []

    while (!this.cancelled) {
      if (this.paused) {
        await this.delay(500)
        continue
      }

      if (this.queue.isEmpty() && this.activeCount === 0) break
      if (this.queue.isEmpty()) {
        await this.delay(100)
        continue
      }

      // Fill up to concurrency limit (read dynamically so live changes take effect)
      while (this.activeCount < this.config.concurrency && !this.queue.isEmpty() && !this.paused && !this.cancelled) {
        const item = this.queue.dequeue()
        if (!item) break

        this.activeCount++
        const isStartPage = item.url === this.project.url
        const p = this.processUrl(item)
          .then(() => (isStartPage ? this.addSitemapPages() : undefined))
          .finally(() => {
            this.activeCount--
          })
        promises.push(p)
      }

      await this.delay(50)
    }

    // Wait for all in-flight downloads
    await Promise.allSettled(promises)
  }

  /**
   * Queue the pages listed in the site's sitemap. This happens after the start
   * page: its redirect is known then, and its own links come first when the
   * number of pages is limited. They count as one click from the start page.
   */
  private async addSitemapPages(): Promise<void> {
    if (!this.config.useSitemap || this.config.maxPages === 1) return
    if (this.cancelled || this.hasReachedPageLimit()) return

    const { origin } = new URL(this.project.url)
    const robots = this.config.respectRobotsTxt
      ? await this.robotsFor(this.project.url)
      : await this.fetchRobots(origin, null)
    const declared = robots.getSitemaps().filter((url) => URL.canParse(url))
    const result = await collectSitemapPages(
      declared.length > 0 ? declared : [`${origin}/sitemap.xml`],
      async (url) => {
        if (this.cancelled) return null
        try {
          await this.downloader.waitForTurn(url)
          return this.cancelled ? null : await this.downloader.getBuffer(url)
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err)
          // Without an entry in robots.txt the address is only a guess
          this.log(declared.length > 0 ? 'warn' : 'debug', `Sitemap could not be read: ${url} (${reason})`)
          return null
        }
      }
    )
    if (this.cancelled) return

    const before = this.queue.totalSeen
    for (const [index, listed] of result.pages.entries()) {
      // Keep the window and the running downloads responsive on long lists
      if (index % 200 === 199) await this.delay(0)
      if (this.cancelled) return
      const url = this.toCrawledUrl(listed)
      const isForeign = this.config.domainRestriction === 'any' && this.filter.isExternal(url)
      if (isForeign || !this.filter.shouldCrawl(url, 1)) continue
      const type = guessResourceType(url)
      this.enqueueUrl(url, this.project.url, 0, type === 'other' ? 'html' : type)
    }
    if (result.files > 0) {
      const added = this.queue.totalSeen - before
      this.log('info', `Sitemap read: ${result.pages.length} pages listed, ${added} added`)
    }
    if (result.truncated) this.log('warn', 'The sitemap is very long; only its first part is used')
    this.emitStats()
  }

  private async processUrl(item: QueueItem): Promise<void> {
    const { url, depth, type } = item
    // Extensionless links (for example routes found in scripts) have an unknown
    // type until they are downloaded, but page limits apply to them as well.
    const pageLike = shouldRenderResource(type, url)
    const pageDepth = item.pageDepth ?? depth
    const isStartPage = url === this.project.url
    this.stats.currentUrl = url
    this.emitStats()

    if (this.hasReachedPageLimit() && this.isPageResource(type) && !this.isSavedHtmlPage(url)) {
      this.stateManager.updateUrlStatus(this.project.id, url, 'skipped', undefined, undefined, undefined, 'page-limit-reached')
      this.stats.skippedUrls++
      return
    }

    // Check filters. Files may come from allowed CDN domains; pages keep the domain restriction.
    if (!this.filter.shouldCrawl(url, depth, isStartPage, type !== 'html')) {
      this.stateManager.updateUrlStatus(this.project.id, url, 'skipped', undefined, undefined, undefined, 'filtered')
      this.stats.skippedUrls++
      return
    }

    // Check robots.txt (after the filters: it may have to be downloaded)
    if (this.config.respectRobotsTxt) {
      const robots = await this.robotsFor(url)
      if (this.cancelled) return
      if (!robots.isAllowed(url)) {
        this.log('debug', `Blocked by robots.txt: ${url}`)
        this.stateManager.updateUrlStatus(this.project.id, url, 'skipped', undefined, undefined, undefined, 'robots.txt')
        this.stats.skippedUrls++
        return
      }
    }

    try {
      let htmlContent: string | null = null
      let buffer: Buffer
      let contentType: string
      let responseHeaders: Record<string, string> = {}
      let renderedHtml = false
      let renderedHtmlBase: string | null = null
      let responseStatus = 200
      let pageEncoding: string | null = null

      // Incremental mode: conditional request for previously completed URLs
      let extraHeaders: Record<string, string> | undefined
      // (only while its file exists, or a 304 would leave it missing)
      if (this.project.schedule?.incrementalOnly === true && this.storage.isRestored(url)) {
        const validators = this.stateManager.getUrlValidators(this.project.id, url)
        if (validators && validators.status === 'completed') {
          if (validators.etag) {
            extraHeaders = { 'If-None-Match': validators.etag }
          } else if (validators.lastModified) {
            extraHeaders = { 'If-Modified-Since': validators.lastModified }
          }
        }
      }

      // Use JS renderer for HTML pages (and extensionless SPA routes) if enabled
      let rendered: RenderResult | null = null
      if (
        this.renderer &&
        pageLike &&
        !this.hasReachedPageLimit() &&
        this.filter.shouldCrawl(url, pageDepth, isStartPage)
      ) {
        // The delay (also robots.txt crawl-delay) applies to rendered pages too.
        await this.downloader.waitForTurn(url)
        if (this.cancelled) return
        try {
          rendered = await this.renderer.render(
            url,
            this.config.jsRenderWaitTime,
            !this.filter.isExternal(url)
          )
        } catch (err) {
          if (this.cancelled) return
          this.recordRenderFailure(url, err instanceof Error ? err.message : String(err))
        }
      }

      if (rendered) {
        this.recordFinalUrl(url, rendered.finalUrl)
        if (this.leavesAllowedSite(url)) {
          this.skipPage(url, 'filtered')
          return
        }
        htmlContent = rendered.html
        renderedHtmlBase = rendered.html
        buffer = Buffer.from(rendered.html, 'utf-8')
        contentType = 'text/html'
        renderedHtml = true
        if (rendered.charset) {
          pageEncoding = rendered.charset
          this.pageCharsets.set(url, rendered.charset)
        }

        // Process dynamically discovered resources
        for (const res of rendered.resources) {
          this.enqueueUrl(res, url, depth, guessResourceType(res))
        }

        // Track skipped XHR/fetch responses for the end-of-crawl summary
        this.ajaxSkipped.non2xx += rendered.skippedApiResponses?.non2xx ?? 0
        this.ajaxSkipped.nonText += rendered.skippedApiResponses?.nonText ?? 0
        this.ajaxSkipped.duplicate += rendered.skippedApiResponses?.duplicate ?? 0

        // Optionally save XHR/fetch responses as static snapshots and bind
        // them into the page so the saved copy can replay them offline.
        if (this.config.captureAjax && rendered.apiResponses.length > 0) {
          const bridgeEntries = await this.saveCapturedResponses(url, depth, rendered.apiResponses)
          if (bridgeEntries.length > 0) {
            htmlContent = injectAjaxBridge(htmlContent, bridgeEntries, rendered.finalUrl)
            buffer = Buffer.from(htmlContent, 'utf-8')
          }
        }
      } else {
        // Static download (also the fallback when JS rendering fails)
        const result = await this.downloader.download(url, extraHeaders)
        if (result.notModified) {
          this.stats.skippedUrls++
          this.stats.unchangedUrls = (this.stats.unchangedUrls ?? 0) + 1
          if (this.storage.isRestored(url)) this.setKept(url, true)
          // Unchanged pages were counted with the restored copy.
          this.log('debug', `Unchanged (304): ${url}`)
          this.emitStats()
          return
        }
        if (!result.success && this.guessedUrls.has(url) && [404, 410].includes(result.statusCode)) {
          this.log('debug', `Not available: ${url}`)
          this.skipPage(url, 'not-available')
          return
        }
        if (!result.success) {
          this.handleFailure(url, result.error || `HTTP ${result.statusCode}`)
          return
        }
        this.recordFinalUrl(url, result.finalUrl)
        contentType = result.contentType
        responseHeaders = result.headers
        responseStatus = result.statusCode

        // Large binaries stream to disk without touching memory
        const streamedPath = this.downloader.takeStreamedFile(url)
        if (streamedPath) {
          await this.saveStreamedFile(url, streamedPath, contentType, result, responseHeaders)
          return
        }

        buffer = await this.downloader.getBuffer(url)
      }

      const mimeType = contentType.split(';')[0].trim().toLowerCase()
      if (mimeType.includes('html') && this.leavesAllowedSite(url)) {
        this.log('debug', `Skipped, redirects to another site: ${url}`)
        this.skipPage(url, 'filtered')
        return
      }
      // The WARC export keeps the original response bytes (before charset
      // normalization) or the rendered DOM without the offline AJAX bridge.
      const originalBody = !renderedHtml && this.warc ? buffer : null
      if (renderedHtml) {
        // JS rendering returns an already-decoded UTF-8 DOM string. Never
        // re-decode it — only fix charset metadata so the saved page declares
        // UTF-8.
        htmlContent = normalizeDecodedHtml(htmlContent ?? buffer.toString('utf-8'))
        buffer = Buffer.from(htmlContent, 'utf-8')
      } else if (
        mimeType === 'text/html' ||
        mimeType === 'application/xhtml+xml' ||
        mimeType === 'text/css' ||
        /javascript|ecmascript/.test(mimeType)
      ) {
        const typeHeader = responseHeaders['content-type'] || ''
        const parentCharset = this.pageCharsets.get(item.parentUrl ?? '')
        if (mimeType.includes('html')) {
          const charset = pageCharset(buffer, typeHeader)
          pageEncoding = charset
          this.pageCharsets.set(url, charset)
        } else {
          const charset = inheritedCharset(buffer, typeHeader, mimeType, parentCharset)
          if (charset) {
            pageEncoding = charset
            this.pageCharsets.set(url, charset)
          }
        }
        buffer = normalizeTextEncoding(buffer, typeHeader, mimeType, parentCharset)
        if (mimeType.includes('html')) htmlContent = buffer.toString('utf-8')
      }

      // MIME filter
      if (!this.filter.shouldDownloadByMime(contentType)) {
        this.stateManager.updateUrlStatus(this.project.id, url, 'skipped', undefined, undefined, undefined, 'mime-filtered')
        this.stats.skippedUrls++
        this.downloader.discardBuffer(url)
        return
      }

      const isPage = pageLike && mimeType.includes('html')
      const linkDepth = isPage ? pageDepth : depth
      if (isPage && !this.filter.shouldCrawl(url, pageDepth, isStartPage)) {
        this.skipPage(url, 'filtered')
        return
      }

      const shouldPersist =
        this.filter.shouldPersist(url, contentType) && this.filter.matchesIncludePatterns(url)

      // Still parse HTML/CSS/JS for discovery, but do not save files excluded by extension filters.
      if (!shouldPersist) {
        this.stateManager.updateUrlStatus(this.project.id, url, 'skipped', undefined, contentType, buffer.length, 'extension-filtered')
        this.stats.skippedUrls++

        if (!htmlContent) {
          htmlContent = contentType.includes('html') ? buffer.toString('utf-8') : null
        }

        const discoveredUrls = this.parseContent(url, buffer, contentType, htmlContent)
        this.downloader.discardBuffer(url)
        this.enqueueDiscovered(discoveredUrls, url, linkDepth)

        this.emitStats()
        return
      }

      // Checked again right before saving: parallel downloads may have used up
      // the limit in the meantime. No await between the check and the count.
      if (isPage) {
        const existingPage = this.isSavedHtmlPage(url)
        if (!existingPage && this.hasReachedPageLimit()) {
          this.skipPage(url, 'page-limit-reached')
          return
        }
        if (!existingPage) this.pagesSaved++
      }

      // Determine local path and save
      const localPath = urlToFilePath(url)
      const savedPath = await this.storage.save(localPath, buffer, contentType, url)
      this.storage.register(url, savedPath)
      this.savedContentTypes.set(url, contentType)

      // Update state
      this.stateManager.updateUrlStatus(
        this.project.id,
        url,
        'completed',
        savedPath,
        contentType,
        buffer.length,
        undefined,
        responseHeaders['etag'] || undefined,
        responseHeaders['last-modified'] || undefined
      )
      this.stateManager.setUrlPageCharset(this.project.id, url, pageEncoding)

      // Update stats
      this.stats.downloadedUrls++
      this.stats.filesDownloaded++
      this.stats.totalBytes += buffer.length
      const resourceType = guessResourceType(url, contentType)
      const typeStats = this.stats.byType[resourceType] || { count: 0, bytes: 0 }
      this.stats.byType[resourceType] = {
        count: typeStats.count + 1,
        bytes: typeStats.bytes + buffer.length
      }

      // Optional WARC export: original response, not the rewritten local file.
      if (this.warc && !this.warcError) {
        const warcBody = renderedHtml
          ? Buffer.from(normalizeDecodedHtml(renderedHtmlBase ?? ''), 'utf-8')
          : originalBody!
        await this.recordWarcResponse({
          url,
          statusCode: renderedHtml ? 200 : responseStatus,
          headers: renderedHtml
            ? { 'content-type': 'text/html; charset=utf-8' }
            : responseHeaders,
          body: warcBody
        })
      }

      // Parse for more URLs
      if (!htmlContent) {
        htmlContent = contentType.includes('html') ? buffer.toString('utf-8') : null
      }

      const discoveredUrls = this.parseContent(url, buffer, contentType, htmlContent)
      this.enqueueDiscovered(discoveredUrls, url, linkDepth)

      this.emitStats()
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.handleFailure(url, message)
    }
  }

  private recordFinalUrl(url: string, finalUrl: string | undefined): void {
    if (finalUrl && finalUrl !== url) {
      this.finalUrls.set(url, finalUrl)
      this.stateManager.setFinalUrl(this.project.id, url, finalUrl)
    } else if (this.finalUrls.delete(url)) {
      this.stateManager.setFinalUrl(this.project.id, url, null)
    }
  }

  /** Host the start page redirects to (for example www.), another name of the site. */
  private get siteAlias(): string | null {
    const finalUrl = this.finalUrls.get(this.project.url)
    return finalUrl ? new URL(finalUrl).hostname : null
  }

  /** True when a redirect led to a host outside the domain restriction. */
  private leavesAllowedSite(url: string): boolean {
    const finalUrl = this.finalUrls.get(url)
    if (!finalUrl) return false
    const host = new URL(finalUrl).hostname
    return host !== this.siteAlias && !this.filter.isDomainAllowed(host)
  }

  /**
   * Address that relative links of a file resolve against: the redirect
   * target. Redirects within the site that only change the scheme or lead to
   * the site's alias host keep the crawled origin, so all files stay in one
   * host folder and robots.txt keeps applying.
   */
  private baseUrlOf(url: string): string {
    const finalUrl = this.finalUrls.get(url)
    if (!finalUrl) return url
    const base = new URL(finalUrl)
    const crawled = new URL(url)
    const origin =
      base.hostname === crawled.hostname && !base.port && !crawled.port
        ? crawled
        : base.hostname === this.siteAlias && base.hostname !== crawled.hostname
          ? new URL(this.project.url)
          : null
    if (origin) {
      base.protocol = origin.protocol
      base.hostname = origin.hostname
      base.port = origin.port
    }
    return base.toString()
  }

  /** Drop a downloaded page that is outside the page or depth limit. */
  private skipPage(url: string, reason: string): void {
    this.stateManager.updateUrlStatus(this.project.id, url, 'skipped', undefined, undefined, undefined, reason)
    this.stats.skippedUrls++
    this.downloader.discardBuffer(url)
    this.emitStats()
  }

  private parseContent(
    url: string,
    buffer: Buffer,
    contentType: string,
    htmlContent: string | null
  ): DiscoveredUrl[] {
    const content = htmlContent ?? buffer.toString('utf-8')
    const baseUrl = this.baseUrlOf(url)
    const mime = contentType.split(';')[0].trim().toLowerCase()

    if (mime.includes('html')) {
      return parseHtml(content, baseUrl)
    }
    if (mime.includes('css')) {
      return parseCss(content, baseUrl)
    }
    if (mime.includes('javascript')) {
      return parseJs(content, baseUrl)
    }
    if (mime.includes('svg')) {
      return parseSvg(content, baseUrl)
    }

    return []
  }

  /**
   * When the start page redirects (http to https, or to www.), absolute links
   * use the new address. Map them to the crawled one, as baseUrlOf() does for
   * relative links, so that they are not foreign and nothing is saved twice.
   */
  private toCrawledUrl(url: string): string {
    const finalUrl = this.finalUrls.get(this.project.url)
    if (!finalUrl || !URL.canParse(url)) return url
    const target = new URL(url)
    const { origin } = new URL(this.project.url)
    if (target.origin === origin || target.origin !== new URL(finalUrl).origin) return url
    return origin + target.pathname + target.search + target.hash
  }

  private enqueueDiscovered(found: DiscoveredUrl[], parentUrl: string, depth: number): void {
    for (const { url, type, sourceAttribute } of found) {
      if (sourceAttribute === 'implicit') this.guessedUrls.add(this.toCrawledUrl(url))
      this.enqueueUrl(url, parentUrl, depth, type)
    }
  }

  private enqueueUrl(foundUrl: string, parentUrl: string, parentDepth: number, discoveredType?: ResourceType): void {
    // tel:, blob: and similar links are no downloads
    if (!/^https?:/i.test(foundUrl)) return
    const rawUrl = this.toCrawledUrl(foundUrl)
    const type = discoveredType || guessResourceType(rawUrl)
    const depth = type === 'html' ? parentDepth + 1 : parentDepth

    if (this.hasReachedPageLimit() && this.isPageResource(type)) {
      return
    }

    const external = this.filter.isExternal(rawUrl)
    const externalPageLimit = this.config.maxExternalPages ?? 0
    if (
      type === 'html' &&
      external &&
      this.config.domainRestriction === 'any' &&
      externalPageLimit > 0 &&
      this.externalPagesQueued >= externalPageLimit
    ) {
      return
    }

    const added = this.queue.enqueue({
      url: rawUrl,
      parentUrl,
      depth,
      pageDepth: parentDepth + 1,
      priority: 0,
      type,
      retries: 0
    })

    if (added) {
      if (type === 'html' && external && this.config.domainRestriction === 'any') {
        this.externalPagesQueued++
      }
      this.stateManager.addUrl(this.project.id, rawUrl, parentUrl, depth, parentDepth + 1)
      this.stats.totalUrls++
      this.emitEvent('url-queued', { url: rawUrl, depth, type })

      const fullChunk = vitePressFullChunkUrl(rawUrl)
      if (fullChunk) this.enqueueUrl(fullChunk, parentUrl, parentDepth, 'js')
    }
  }

  /**
   * Save XHR/fetch responses (JSON, text, XML) captured while the page ran.
   * They land next to regular downloads under the mirror's URL structure.
   */
  private async saveCapturedResponses(
    pageUrl: string,
    depth: number,
    responses: CapturedApiResponse[]
  ): Promise<AjaxBridgeEntry[]> {
    let savedAny = false
    const bridgeEntries: AjaxBridgeEntry[] = []

    for (const response of responses) {
      const contentType = response.contentType || 'application/octet-stream'

      // Already saved in this run (another page): still bind the fresh
      // snapshot into this page so it works offline.
      if (this.storage.getLocalPath(response.url) && !this.storage.isRestored(response.url)) {
        bridgeEntries.push({
          url: response.url,
          status: response.status,
          contentType,
          body: response.body
        })
        continue
      }

      if (!this.filter.shouldCrawl(this.toCrawledUrl(response.url), depth)) continue
      if (!this.filter.shouldDownloadByMime(contentType)) continue
      if (!this.filter.shouldPersist(response.url, contentType)) {
        // No file for an excluded type, but the saved page still needs the data
        bridgeEntries.push({
          url: response.url,
          status: response.status,
          contentType,
          body: response.body
        })
        continue
      }

      try {
        const localPath = urlToApiFilePath(response.url, contentType)
        const buffer = Buffer.from(response.body, 'utf-8')
        const savedPath = await this.storage.save(localPath, buffer, contentType, response.url)
        this.storage.register(response.url, savedPath)
        this.setKept(response.url, false)
        this.savedContentTypes.set(response.url, contentType)

        this.stateManager.addUrl(this.project.id, response.url, pageUrl, depth, depth + 1)
        this.stateManager.updateUrlStatus(
          this.project.id,
          response.url,
          'completed',
          savedPath,
          contentType,
          buffer.length
        )

        this.stats.downloadedUrls++
        this.stats.filesDownloaded++
        this.stats.totalBytes += buffer.length
        const resourceType = guessResourceType(response.url, contentType)
        const typeStats = this.stats.byType[resourceType] || { count: 0, bytes: 0 }
        this.stats.byType[resourceType] = {
          count: typeStats.count + 1,
          bytes: typeStats.bytes + buffer.length
        }
        await this.recordWarcResponse({
          url: response.url,
          statusCode: response.status,
          headers: { 'content-type': contentType },
          body: buffer
        })
        this.log('info', `Saved AJAX snapshot: ${response.url}`)
        savedAny = true
        this.ajaxSnapshotsSaved++
        bridgeEntries.push({
          url: response.url,
          status: response.status,
          contentType,
          body: response.body
        })
      } catch {
        // A failed snapshot must never fail the page crawl
      }
    }

    if (savedAny) this.emitStats()
    return bridgeEntries
  }

  private async rewriteAllUrls(): Promise<void> {
    this.log('info', 'Rewriting URLs for offline browsing...')
    const lookup = (url: string): string | null =>
      this.storage.getLocalPath(url) ?? this.storage.getLocalPath(this.toCrawledUrl(url))
    const { readFile } = await import('node:fs/promises')
    const { readFileSync } = await import('node:fs')
    const { join, posix } = await import('node:path')

    const placeholderPath = imagePlaceholderPath(urlToFilePath(this.project.url).split('/')[0])
    let placeholderUsed = false
    const rewriteOptions = {
      placeholderPath,
      isImageWanted: (url: string) => this.filter.isFileWanted(url),
      onPlaceholderUsed: () => { placeholderUsed = true }
    }

    const mappings = this.storage.getAllMappings()
    const urlByLocalPath = new Map<string, string>()
    for (const [mappedUrl, localPath] of mappings) {
      if (!urlByLocalPath.has(localPath)) urlByLocalPath.set(localPath, mappedUrl)
    }

    // Load a saved JS module by its original URL (used by the ES-module inliner).
    const loadModule = (moduleUrl: string): LocalModule | null => {
      const localPath = this.storage.getLocalPath(moduleUrl)
      if (!localPath) return null
      const mime = (this.savedContentTypes.get(moduleUrl) || '').toLowerCase()
      const isJs =
        mime.includes('javascript') || mime.includes('ecmascript') || /\.m?js$/i.test(localPath)
      if (!isJs) return null
      try {
        return {
          url: moduleUrl,
          code: readFileSync(join(this.storage.root, localPath), 'utf-8')
        }
      } catch {
        return null
      }
    }

    // Resolve a rewritten relative <script src> back to a saved local module.
    const resolveScriptSrc = (pageLocalPath: string, src: string): LocalModule | null => {
      const cleaned = src.trim()
      if (!cleaned) return null
      if (/^[a-z][a-z0-9+.-]*:/i.test(cleaned) || cleaned.startsWith('//')) return null
      let pathOnly = cleaned.split('#')[0].split('?')[0]
      try {
        pathOnly = decodeURIComponent(pathOnly)
      } catch { /* keep raw path */ }
      if (!pathOnly || pathOnly.startsWith('/')) return null
      const localPath = posix.normalize(
        posix.join(posix.dirname(pageLocalPath.replace(/\\/g, '/')), pathOnly)
      )
      if (localPath === '..' || localPath.startsWith('../') || localPath.startsWith('/')) {
        return null
      }
      const originalUrl = urlByLocalPath.get(localPath)
      if (!originalUrl) return null
      return loadModule(originalUrl)
    }

    // Offline URL expression for import.meta.url inside inlined modules.
    // Relative paths are resolved at runtime from the saved HTML file URL,
    // so the mirror keeps working if the output folder is moved.
    const encodeRelativePath = (relative: string): string =>
      relative
        .split('/')
        .map((segment) => encodeURIComponent(segment))
        .join('/')

    const moduleUrlExpression = (pageLocalPath: string, moduleUrl: string): string | null => {
      const moduleLocalPath = this.storage.getLocalPath(moduleUrl)
      if (!moduleLocalPath) return null
      const normPage = pageLocalPath.replace(/\\/g, '/')
      const normModule = moduleLocalPath.replace(/\\/g, '/')
      const relative = posix.relative(posix.dirname(normPage), normModule)
      if (!relative) return null
      return `new URL(${JSON.stringify(encodeRelativePath(relative))}, document.URL).href`
    }

    // Saved host root (output-root/<host>/) for root-relative URLs such as
    // import.meta.resolve('/assets/chunk.css') or Vite preload helpers.
    const moduleHostUrlExpression = (pageLocalPath: string, moduleUrl: string): string | null => {
      const moduleLocalPath = this.storage.getLocalPath(moduleUrl)
      if (!moduleLocalPath) return null
      const normPage = pageLocalPath.replace(/\\/g, '/')
      const normModule = moduleLocalPath.replace(/\\/g, '/')
      const hostDir = normModule.split('/')[0]
      if (!hostDir) return null
      const relative = posix.relative(posix.dirname(normPage), hostDir)
      const prefix = relative ? relative + '/' : './'
      return `new URL(${JSON.stringify(encodeRelativePath(prefix))}, document.URL).href`
    }

    const ASSET_EXTENSIONS = new Set([
      '.css', '.js', '.mjs', '.svg', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif',
      '.ico', '.bmp', '.woff', '.woff2', '.ttf', '.otf', '.eot', '.wasm', '.mp4', '.webm',
      '.mp3', '.ogg', '.wav', '.pdf'
    ])

    // Root-relative asset literals resolved against import.meta.url in JS
    // (for example Vite's new URL(`/assets/hero.svg`, import.meta.url)).
    const resolveModuleAssetUrl = (moduleUrl: string, rawUrl: string): string | null => {
      const moduleLocalPath = this.storage.getLocalPath(moduleUrl)
      if (!moduleLocalPath) return null
      let absoluteUrl: string
      try {
        absoluteUrl = new URL(rawUrl, moduleUrl).toString()
      } catch {
        return null
      }
      const assetLocalPath = this.storage.getLocalPath(absoluteUrl)
      if (!assetLocalPath) return null
      const extension = posix.extname(assetLocalPath).toLowerCase()
      if (!ASSET_EXTENSIONS.has(extension)) return null
      const moduleDir = posix.dirname(moduleLocalPath.replace(/\\/g, '/'))
      const relative = posix.relative(moduleDir, assetLocalPath.replace(/\\/g, '/'))
      if (!relative) return null
      return encodeRelativePath(relative)
    }

    let rewrittenCount = 0
    let inlinedModuleScripts = 0
    let skippedModuleScripts = 0

    const knownLocalPaths = new Set([...mappings.values()].map((p) => p.replace(/\\/g, '/')))

    for (const [mappedUrl, localPath] of mappings) {
      const url = this.storage.getOriginalUrl(mappedUrl)
      const mime = this.savedContentTypes.get(url) || ''
      const isHtml = mime.includes('html') || /\.x?html?$/i.test(localPath)
      const isCss = mime.includes('css') || /\.css$/i.test(localPath)
      const isSvg = mime.includes('svg') || /\.svg$/i.test(localPath)
      if (!isHtml && !isCss && !isSvg) continue
      const baseUrl = this.baseUrlOf(url)
      // The redirect target itself may not be saved: point it at this file.
      const pageLookup = (target: string): string | null =>
        target === baseUrl ? localPath : lookup(target)

      try {
        // Files rewritten by an earlier run only need links to newly saved
        // files. Their local links must not be resolved against the page URL
        // again, and their module scripts are already inlined.
        const linksOnly = this.alreadyRewritten.has(url) && this.storage.isRestored(url)
        const isLocalLink = linksOnly
          ? (raw: string, fromPath: string): boolean => {
              if (!raw.startsWith('.')) return false
              const target = posix.join(posix.dirname(fromPath.replace(/\\/g, '/')), raw)
              const file = target.split(/[?#]/)[0]
              return [target, file, safeDecode(file)].some((path) => knownLocalPaths.has(path))
            }
          : undefined

        // Mappings store output-root-relative paths; resolve before reading.
        const absoluteFile = join(this.storage.root, localPath)
        const content = await readFile(absoluteFile, 'utf-8')
        if (isSvg && content.includes('\uFFFD')) continue // not UTF-8, or compressed
        let rewritten = isHtml || isSvg
          ? rewriteHtml(content, baseUrl, pageLookup, isLocalLink, rewriteOptions)
          : rewriteCss(content, baseUrl, pageLookup, isLocalLink)

        if (isHtml && !linksOnly) {
          const scriptBase =
            resolveLocalBase(content, baseUrl, localPath, pageLookup)?.localPath ?? localPath
          const inlined = inlineHtmlModuleScripts(rewritten, {
            pageUrl: baseUrl,
            resolveScriptSrc: (src) => resolveScriptSrc(scriptBase, src),
            loadModule,
            moduleUrlExpression: (moduleUrl) => moduleUrlExpression(localPath, moduleUrl),
            moduleHostUrlExpression: (moduleUrl) => moduleHostUrlExpression(localPath, moduleUrl),
            resolveAssetUrl: (moduleUrl, rawUrl) => resolveModuleAssetUrl(moduleUrl, rawUrl)
          })
          rewritten = inlined.html
          inlinedModuleScripts += inlined.inlined
          skippedModuleScripts += inlined.skipped
        }

        if (rewritten !== content) {
          await this.storage.save(localPath, Buffer.from(rewritten, 'utf-8'))
          rewrittenCount++
        }
        if (!linksOnly) this.stateManager.markUrlRewritten(this.project.id, url)
      } catch { /* skip unreadable file */ }
    }

    if (placeholderUsed) {
      const placeholderFile = join(this.storage.root, placeholderPath)
      await mkdir(dirname(placeholderFile), { recursive: true })
      await writeFile(placeholderFile, IMAGE_PLACEHOLDER_SVG, 'utf-8')
    }

    // Free memory
    this.savedContentTypes.clear()
    this.alreadyRewritten.clear()
    this.log('info', `URL rewriting complete (${rewrittenCount} files updated)`)
    if (inlinedModuleScripts > 0) {
      this.log('info', `Inlined ${inlinedModuleScripts} module script(s) for offline file:// use`)
    }
    if (skippedModuleScripts > 0) {
      this.log('warn', `${skippedModuleScripts} module script(s) kept external (circular imports or too large)`)
    }
  }

  /** Open the optional WARC archive; a failure must never stop the crawl. */
  private async openWarc(append: boolean): Promise<void> {
    const path = getWarcPath(this.project.outputDir)
    const writer = new WarcWriter({ filePath: path, append })
    this.warc = writer
    try {
      await writer.open()
      this.log('info', `WARC archive enabled: ${path}`, path)
    } catch (err) {
      // Keep the writer: finalizeWarc() closes the handle, removes an empty
      // archive and records the failure for the CLI.
      this.warcError = errorMessage(err)
      this.log(
        'warn',
        `WARC archive could not be opened: ${this.warcError}. Continuing without WARC export.`,
        path
      )
    }
  }

  private async recordWarcResponse(input: WarcResponseInput): Promise<void> {
    await this.writeToWarc((writer) => writer.addResponse(input))
  }

  private async recordWarcFileResponse(input: WarcFileResponseInput): Promise<void> {
    await this.writeToWarc((writer) => writer.addResponseFromFile(input))
  }

  /** Serialize a WARC write; on failure log once and keep mirroring. */
  private async writeToWarc(task: (writer: WarcWriter) => Promise<void>): Promise<void> {
    const writer = this.warc
    if (!writer || this.warcError) return
    try {
      await task(writer)
    } catch (err) {
      // Keep the writer until finalizeWarc() so it can close the file, clean
      // up an empty archive and report the real outcome.
      this.warcError = errorMessage(err)
      this.log(
        'warn',
        `WARC export stopped: ${this.warcError}. The offline mirror continues normally.`
      )
    }
  }

  private async finalizeWarc(): Promise<void> {
    const writer = this.warc
    if (!writer) return
    this.warc = null
    const path = writer.filePath
    const error = this.warcError ?? undefined

    let result: WarcCloseResult
    try {
      result = await writer.close()
    } catch (err) {
      const closeError = errorMessage(err)
      this.warcResult = { status: 'failed', path, responses: 0, bytes: 0, error: closeError }
      this.log('warn', `WARC archive could not be finalized: ${closeError}`)
      return
    }

    // A fresh archive that captured nothing is not worth keeping.
    if (result.created && result.responses === 0) {
      await unlink(result.path).catch(() => {})
      if (error) {
        this.warcResult = { status: 'failed', path, responses: 0, bytes: 0, error }
      } else {
        this.warcResult = { status: 'empty', path, responses: 0, bytes: 0 }
        this.log('info', 'WARC archive not created: no files were captured', path)
      }
      return
    }

    if (error) {
      this.warcResult = {
        status: 'failed',
        path,
        responses: result.responses,
        bytes: result.bytes,
        error
      }
      this.log(
        'warn',
        `WARC archive incomplete: ${result.path} (${result.responses} responses, ${formatBytes(result.bytes)}); ${error}`,
        result.path
      )
      return
    }

    this.warcResult = {
      status: 'saved',
      path: result.path,
      responses: result.responses,
      bytes: result.bytes
    }
    this.log(
      'info',
      `WARC archive saved: ${result.path} (${result.responses} responses, ${formatBytes(result.bytes)})`,
      result.path
    )
  }

  /** Count a failed JS render and log it (capped to avoid flooding). */
  private recordRenderFailure(url: string, error: string): void {
    this.stats.renderFailures = (this.stats.renderFailures ?? 0) + 1
    if (this.stats.renderFailures <= 10) {
      this.log('warn', `JS render failed for ${url}: ${error}. Falling back to static download.`)
    } else if (this.stats.renderFailures === 11) {
      this.log('warn', 'Further JS render failures are counted but not logged individually.')
    }
  }

  private handleFailure(url: string, error: string): void {
    // Requests aborted by cancel() did not really fail: leave the URL state
    // untouched (pending) so resuming the crawl downloads it.
    if (this.cancelled) {
      this.log('debug', `Interrupted by cancel: ${url}`)
      return
    }
    this.downloader.discardBuffer(url) // body of an error page
    this.stats.failedUrls++
    if (this.project.schedule?.incrementalOnly === true && this.storage.isRestored(url)) {
      // Update run: the copy on disk stays part of the mirror.
      this.setKept(url, true)
      this.log('error', `Failed: ${url} — ${error}. Keeping the saved copy.`)
      this.emitStats()
      return
    }
    this.stateManager.updateUrlStatus(this.project.id, url, 'failed', undefined, undefined, undefined, error)
    this.log('error', `Failed: ${url} — ${error}`)
    this.emitStats()
  }

  /**
   * Move a streamed large binary into the output directory. Streamed files
   * are non-text by construction, so there is nothing to parse for link
   * discovery — MIME/extension filters still apply.
   */
  private async saveStreamedFile(
    url: string,
    tempPath: string,
    contentType: string,
    result: DownloadResult,
    responseHeaders: Record<string, string>
  ): Promise<void> {
    try {
      const wantedType = this.filter.shouldDownloadByMime(contentType)
      if (!wantedType || !this.filter.shouldPersist(url, contentType) || !this.filter.matchesIncludePatterns(url)) {
        await unlink(tempPath).catch(() => {})
        this.stateManager.updateUrlStatus(
          this.project.id, url, 'skipped', undefined, contentType, result.size,
          wantedType ? 'extension-filtered' : 'mime-filtered'
        )
        this.stats.skippedUrls++
        this.emitStats()
        return
      }

      const localPath = urlToFilePath(url)
      const savedPath = await this.storage.saveFromFile(tempPath, localPath, contentType, url)
      this.storage.register(url, savedPath)
      this.savedContentTypes.set(url, contentType)

      this.stateManager.updateUrlStatus(
        this.project.id,
        url,
        'completed',
        savedPath,
        contentType,
        result.size,
        undefined,
        responseHeaders['etag'] || undefined,
        responseHeaders['last-modified'] || undefined
      )

      this.stats.downloadedUrls++
      this.stats.filesDownloaded++
      this.stats.totalBytes += result.size
      const resourceType = guessResourceType(url, contentType)
      const typeStats = this.stats.byType[resourceType] || { count: 0, bytes: 0 }
      this.stats.byType[resourceType] = {
        count: typeStats.count + 1,
        bytes: typeStats.bytes + result.size
      }
      await this.recordWarcFileResponse({
        url,
        statusCode: result.statusCode,
        headers: responseHeaders,
        filePath: join(this.storage.root, savedPath)
      })
      this.log('info', `Saved (streamed, ${Math.round(result.size / 1024 / 1024)}MB): ${url}`)
      this.emitStats()
    } catch (err) {
      await unlink(tempPath).catch(() => {})
      this.handleFailure(url, err instanceof Error ? err.message : String(err))
    }
  }

  /** Rules of the site an address belongs to; without a robots.txt all is allowed. */
  private robotsFor(url: string): Promise<RobotsParser> {
    const { origin, host } = new URL(url)
    let robots = this.robots.get(origin)
    if (!robots) {
      robots = this.fetchRobots(origin, host)
      this.robots.set(origin, robots)
    }
    return robots
  }

  /** `host` is null when only the sitemaps are wanted, not the rules. */
  private async fetchRobots(origin: string, host: string | null): Promise<RobotsParser> {
    const robots = new RobotsParser()
    try {
      const robotsUrl = `${origin}/robots.txt`
      const buffer = await this.downloader.getBuffer(robotsUrl)
      robots.parse(robotsUrl, buffer.toString('utf-8'), this.config.userAgent)

      const delay = robots.getCrawlDelay()
      if (delay > 0 && host !== null) {
        this.downloader.setCrawlDelay(host, delay)
        if (delay > this.config.requestDelay) {
          this.log('info', `robots.txt crawl-delay applied for ${host}: ${delay}ms`)
        }
      }
    } catch {
      this.log('debug', `No robots.txt found or failed to fetch: ${origin}`)
    }
    return robots
  }

  private updateStatus(status: CrawlProject['status']): void {
    this.project.status = status
    this.stateManager.updateProject(this.project.id, {
      status,
      stats: this.stats
    })
  }

  private emitStats(): void {
    this.stats.downloadSpeed = this.downloader.speed
    this.stats.duration = this.activeTime()
    this.emitEvent('stats-update', this.stats)
  }

  private emitEvent(type: string, data: unknown): void {
    this.emit('crawl-event', {
      type,
      data,
      timestamp: new Date().toISOString()
    })
  }

  private hasReachedPageLimit(): boolean {
    return this.config.maxPages > 0 && this.pagesSaved >= this.config.maxPages
  }

  private isPageResource(type: ResourceType): boolean {
    return type === 'html'
  }

  private emitActiveDownloads(): void {
    const rows = Array.from(this.activeDownloads.entries()).map(([url, state]) => {
      const parsed = new URL(url)
      const filename = basename(parsed.pathname) || parsed.hostname
      const percent = state.total > 0
        ? Math.max(0, Math.min(100, Math.round((state.downloaded / state.total) * 100)))
        : 0

      return {
        url,
        filename,
        percent
      }
    })

    this.emitEvent('active-downloads', rows)
  }

  private log(level: LogEntry['level'], message: string, url?: string): void {
    const entry: LogEntry = {
      level,
      message,
      url,
      timestamp: new Date().toISOString()
    }
    this.emit('log', entry)
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms))
  }
}

/**
 * Decide whether a queued resource should be rendered in the headless browser.
 * HTML pages always render; "other" URLs render only when they look like a page
 * (extensionless SPA routes or HTML files). Data files such as JSON or XML must
 * be downloaded as-is — rendering them makes Chromium save its text-viewer
 * HTML instead of the real payload.
 */
export function shouldRenderResource(type: ResourceType, url: string): boolean {
  if (type === 'html') return true
  if (type !== 'other') return false
  try {
    const ext = extname(new URL(url).pathname).toLowerCase()
    return ext === '' || ext === '.html' || ext === '.htm' || ext === '.xhtml'
  } catch {
    return false
  }
}

/**
 * VitePress builds two chunks per page. The saved HTML only references
 * `page.md.<hash>.lean.js`; client-side navigation loads `page.md.<hash>.js`.
 * Returns the URL of the second one so in-site links work in the mirror.
 */
export function vitePressFullChunkUrl(url: string): string | null {
  const match = /^([^?#]+\.md\.[\w-]+)\.lean\.js$/.exec(url)
  return match ? `${match[1]}.js` : null
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
  return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB'
}
