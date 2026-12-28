import { createGunzip, createInflate, createInflateRaw, createBrotliDecompress } from 'node:zlib'
import { EventEmitter, once } from 'node:events'
import type { Readable } from 'node:stream'
import { createWriteStream } from 'node:fs'
import { unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CookieJar } from 'tough-cookie'
import PQueue from 'p-queue'
import { request, ProxyAgent } from 'undici'
import { requestTimeout, type CrawlConfig, type DownloadResult } from './types'

export interface DownloadOptions {
  url: string
  headers?: Record<string, string>
}

interface RawResponse {
  data: Buffer
  statusCode: number
  headers: Record<string, string>
  contentType: string
  finalUrl: string
  notModified?: boolean
  /** When set, the body was streamed to this temp file (data is empty). */
  size?: number
  file?: string
}

/** Error that must not be retried (e.g. max-size abort, cancellation). */
class NonRetryableError extends Error {}

/**
 * Responses larger than this (and not text-like) stream straight to a temp
 * file on disk instead of being buffered in memory.
 */
const STREAM_THRESHOLD = 8 * 1024 * 1024

function isTextContentType(contentType: string): boolean {
  const mime = contentType.toLowerCase()
  return (
    mime.includes('text/') ||
    mime.includes('html') ||
    mime.includes('css') ||
    mime.includes('javascript') ||
    mime.includes('json') ||
    mime.includes('xml') ||
    mime.includes('svg')
  )
}

const COOKIE_ATTRIBUTE_KEYS =
  /^(path|domain|expires|max-age|secure|httponly|samesite|partitioned)$/i

/** Longest time a timer can wait; more would not wait at all. */
const MAX_TIMER_MS = 2 ** 31 - 1

const withoutWww = (host: string): string => host.toLowerCase().replace(/^www\./, '')

/** example.com and www.example.com are one site; other subdomains are not. */
export function isSameSiteHost(a: string, b: string): boolean {
  return a !== '' && withoutWww(a) === withoutWww(b)
}

/** The address itself and the same one with or without "www.". */
export function siteAddresses(url: string): string[] {
  if (!URL.canParse(url)) return []
  const { hostname } = new URL(url)
  const other = hostname.startsWith('www.') ? hostname.slice(4) : `www.${hostname}`
  const isName = hostname.includes('.') && !/^[\d.]+$/.test(hostname) && !hostname.startsWith('[')
  if (!isName) return [url]
  const variant = new URL(url)
  variant.hostname = other
  return [url, variant.toString()]
}

/** Cookies of the project's login; kept but not used while the login is "none". */
export function getAuthCookies(config: Pick<CrawlConfig, 'auth'>): string {
  const cookies = (config.auth?.type !== 'none' && config.auth?.cookies) || ''
  // Copied from the browser's developer tools together with the header name
  return cookies.replace(/^\s*cookie\s*:\s*/gim, '')
}

/** Credential headers of the project; only for requests to its own host. */
export function getAuthHeaders(config: Pick<CrawlConfig, 'auth'>): Record<string, string> {
  const auth = config.auth
  if (!auth || auth.type === 'none') return {}

  if (auth.type === 'basic' && auth.username) {
    const encoded = Buffer.from(`${auth.username}:${auth.password || ''}`).toString('base64')
    return { Authorization: `Basic ${encoded}` }
  }

  return auth.headers || {}
}

/** Some servers send "deflate" without the zlib header; look at the first bytes. */
async function startsWithZlibHeader(body: Readable): Promise<boolean> {
  if (!body.readableLength && !body.readableEnded) {
    await Promise.race([once(body, 'readable'), once(body, 'end')])
  }
  const start = body.read() as Buffer | null
  if (!start) return true
  body.unshift(start)
  return (start[0] & 0x0f) === 8 && (start.length < 2 || start.readUInt16BE(0) % 31 === 0)
}

/** Longest wait for an answer over http:// when https:// does not work. */
const HTTP_CHECK_TIMEOUT = 10_000

/** Longest wait that a server may ask for with Retry-After. */
const MAX_RETRY_AFTER = 60_000

function retryAfterMs(headers: Record<string, string>): number {
  const value = headers['retry-after']?.trim()
  if (!value) return 0
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now()
  return Number.isFinite(ms) ? Math.min(MAX_RETRY_AFTER, Math.max(0, ms)) : 0
}

export class Downloader extends EventEmitter {
  private queue: PQueue
  private cookieJar = new CookieJar()
  private config: CrawlConfig
  private dispatcher: ProxyAgent | null = null
  /** Requests in flight, from connecting until the last body byte. */
  private activeRequests = new Set<AbortController>()
  /** Ends running delays early so cancel() does not wait for them. */
  private delayWakers = new Set<() => void>()
  private paused = false
  private cancelled = false
  /** robots.txt crawl-delay per host, and when its next request may start. */
  private crawlDelays = new Map<string, { interval: number; next: number }>()
  private pauseWaiters: Array<() => void> = []
  private originHost = ''
  /** Origins that sent any response in this run, also an error page. */
  private answeredOrigins = new Set<string>()
  private totalBytesDownloaded = 0
  private speedSamples: { bytes: number; time: number }[] = []
  private downloadedData = new Map<string, Buffer>()
  private streamedFiles = new Map<string, string>()
  private streamCounter = 0
  /** How many reasons (speed limit, slow disk) currently pause a stream. */
  private holds = new WeakMap<NodeJS.ReadableStream, number>()
  private throttleWindowStart = Date.now()
  private throttleBytesInWindow = 0

  constructor(config: CrawlConfig) {
    super()
    this.config = config
    this.queue = new PQueue({ concurrency: Math.max(1, config.concurrency || 1) })

    if (config.proxy?.host && config.proxy.port > 0) {
      const protocol = config.proxy.protocol || 'http'
      const uri = `${protocol}://${config.proxy.host}:${config.proxy.port}`
      const token =
        config.proxy.username !== undefined
          ? 'Basic ' +
            Buffer.from(`${config.proxy.username}:${config.proxy.password || ''}`).toString(
              'base64'
            )
          : undefined
      this.dispatcher = new ProxyAgent({ uri, token })
    }
  }

  /** Restrict credential headers to the crawl's origin site (anti-leak). */
  setOriginHost(url: string): void {
    try {
      this.originHost = new URL(url).hostname
    } catch {
      this.originHost = ''
    }
  }

  get pending(): number {
    return this.queue.pending
  }

  get speed(): number {
    const now = Date.now()
    this.speedSamples = this.speedSamples.filter((s) => now - s.time < 5000)
    if (this.speedSamples.length < 2) return 0
    const oldest = this.speedSamples[0]
    const newest = this.speedSamples[this.speedSamples.length - 1]
    const elapsed = (newest.time - oldest.time) / 1000
    if (elapsed <= 0) return 0
    return (newest.bytes - oldest.bytes) / elapsed
  }

  setConcurrency(concurrency: number): void {
    this.queue.concurrency = concurrency
    this.config.concurrency = concurrency
  }

  setRequestDelay(delayMs: number): void {
    this.config.requestDelay = Math.max(0, Math.round(delayMs || 0))
  }

  /** Keep this time between two requests to a host, however many run in parallel. */
  setCrawlDelay(host: string, delayMs: number): void {
    this.crawlDelays.set(host, { interval: delayMs, next: Date.now() + delayMs })
  }

  /** Wait for the request delay, or for the host's crawl-delay when it is longer. */
  async waitForTurn(url: string): Promise<void> {
    const requestDelay = this.config.requestDelay
    const crawlDelay = this.crawlDelays.get(new URL(url).host)
    if (!crawlDelay || crawlDelay.interval <= requestDelay) {
      if (requestDelay > 0) await this.delay(requestDelay)
      return
    }
    const start = Math.max(Date.now(), crawlDelay.next)
    crawlDelay.next = start + crawlDelay.interval
    await this.delay(start - Date.now())
  }

  setDownloadSpeedLimit(kbps: number): void {
    this.config.downloadSpeedLimit = Math.max(0, Math.round(kbps || 0))
  }

  async download(url: string, extraHeaders?: Record<string, string>): Promise<DownloadResult> {
    if (this.cancelled) {
      return this.errorResult(url, 'Download cancelled')
    }

    return (this.queue.add(async () => {
      // Pause gate: wait here instead of failing, so nothing is ever lost.
      await this.waitWhilePaused()
      if (this.cancelled) return this.errorResult(url, 'Download cancelled')

      await this.waitForTurn(url)
      if (this.cancelled) return this.errorResult(url, 'Download cancelled')

      return this.downloadWithRetry(url, extraHeaders ?? {}, this.config.retries)
    }) as Promise<DownloadResult>)
  }

  pause(): void {
    this.paused = true
    this.queue.pause()
  }

  resume(): void {
    this.paused = false
    this.queue.start()
    const waiters = this.pauseWaiters.splice(0)
    for (const w of waiters) w()
  }

  cancel(): void {
    this.cancelled = true
    this.resume() // release pause-gated tasks so they can exit cleanly
    for (const controller of this.activeRequests) controller.abort()
    for (const wake of [...this.delayWakers]) wake()
    // Remove temp files of streamed downloads that were never consumed
    for (const [, file] of this.streamedFiles) {
      unlink(file).catch(() => {})
    }
    this.streamedFiles.clear()
  }

  /**
   * Accepts either raw Set-Cookie lines ("sid=x; Path=/; HttpOnly", one per
   * line) or bare browser-style pairs ("name=value; name2=value2") without
   * losing attributes.
   */
  setCookies(url: string, cookies: string): void {
    const rebuilt: string[] = []

    for (const line of cookies.split(/\r?\n/)) {
      const trimmedLine = line.trim()
      if (!trimmedLine) continue

      // Full Set-Cookie line including the header name
      if (/^set-cookie\s*:/i.test(trimmedLine)) {
        const raw = trimmedLine.replace(/^set-cookie\s*:/i, '').trim()
        try {
          this.cookieJar.setCookieSync(raw, url)
        } catch { /* skip invalid */ }
        continue
      }

      // "name=value; name2=value2" pairs; attributes such as Path=/ stay with
      // the cookie before them
      for (const part of trimmedLine.split(';')) {
        const frag = part.trim()
        if (!frag) continue
        const eq = frag.indexOf('=')
        const key = eq > 0 ? frag.slice(0, eq).trim() : ''
        if (eq <= 0 || COOKIE_ATTRIBUTE_KEYS.test(key)) {
          // Attribute fragment: attach to previously built cookie if possible
          if (rebuilt.length > 0) rebuilt[rebuilt.length - 1] += `; ${frag}`
          continue
        }
        rebuilt.push(frag)
      }
    }

    for (const pair of rebuilt) {
      // Bare pairs carry no attributes, but these names are refused without
      let raw = pair
      const secureOnly = /^__(secure|host)-/i.test(raw)
      if (secureOnly && !/;\s*secure\s*(;|$)/i.test(raw)) raw += '; Secure'
      if (/^__host-/i.test(raw) && !/;\s*path\s*=/i.test(raw)) raw += '; Path=/'
      try {
        // An http:// project address often redirects to https://
        this.cookieJar.setCookieSync(raw, secureOnly ? url.replace(/^http:/i, 'https:') : url)
      } catch { /* skip invalid */ }
    }
  }

  private async waitWhilePaused(): Promise<void> {
    while (this.paused && !this.cancelled) {
      await new Promise<void>((resolve) => this.pauseWaiters.push(resolve))
    }
  }

  private async downloadWithRetry(
    url: string,
    extraHeaders: Record<string, string>,
    retriesLeft: number
  ): Promise<DownloadResult> {
    if (this.cancelled) return this.errorResult(url, 'Download cancelled')
    try {
      this.emit('download-start', { url })
      const response = await this.performRequest(url, extraHeaders, 0)

      const size = response.size ?? response.data.length
      const success = response.statusCode >= 200 && response.statusCode < 400

      // Retry transient server errors that returned a response body
      const retryableStatus =
        !success && (response.statusCode >= 500 || [408, 429].includes(response.statusCode))
      if (retryableStatus && retriesLeft > 0 && !this.cancelled) {
        if (response.file) unlink(response.file).catch(() => {})
        const pause = this.config.retryDelay * (this.config.retries - retriesLeft + 1)
        await this.delay(Math.max(pause, retryAfterMs(response.headers)))
        await this.waitWhilePaused()
        return this.downloadWithRetry(url, extraHeaders, retriesLeft - 1)
      }

      this.emit('download-complete', { url, size, contentType: response.contentType })
      if (response.file) {
        // Large binary: hand the temp file to the crawler via takeStreamedFile
        this.streamedFiles.set(url, response.file)
      } else if (!response.notModified) {
        this.downloadedData.set(url, response.data)
      }

      return {
        url,
        localPath: '',
        statusCode: response.statusCode,
        contentType: response.contentType,
        size,
        success,
        headers: response.headers,
        finalUrl: response.finalUrl,
        notModified: response.notModified === true
      }
    } catch (err) {
      if (
        !(err instanceof NonRetryableError) &&
        retriesLeft > 0 &&
        !this.cancelled
      ) {
        await this.delay(this.config.retryDelay * (this.config.retries - retriesLeft + 1))
        await this.waitWhilePaused()
        return this.downloadWithRetry(url, extraHeaders, retriesLeft - 1)
      }
      const message = err instanceof Error ? err.message : String(err)
      this.emit('download-error', { url, error: message })
      return this.errorResult(url, message)
    }
  }

  private async performRequest(
    url: string,
    extraHeaders: Record<string, string>,
    redirectCount: number
  ): Promise<RawResponse> {
    const controller = new AbortController()
    this.activeRequests.add(controller)
    try {
      return await this.fetchResponse(url, extraHeaders, redirectCount, controller.signal)
    } catch (err) {
      controller.abort() // drop the connection of a half-read body
      throw err
    } finally {
      this.activeRequests.delete(controller)
    }
  }

  private async fetchResponse(
    url: string,
    extraHeaders: Record<string, string>,
    redirectCount: number,
    signal: AbortSignal
  ): Promise<RawResponse> {
    if (redirectCount > 10) {
      throw new Error('Too many redirects')
    }

    const parsed = new URL(url)

    let cookieHeader = ''
    try {
      cookieHeader = this.cookieJar.getCookieStringSync(url)
    } catch { /* ignore */ }

    const headers: Record<string, string> = {
      'User-Agent': this.config.userAgent,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.5',
      'Accept-Encoding': 'gzip, deflate, br',
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      ...(isSameSiteHost(parsed.hostname, this.originHost) ? getAuthHeaders(this.config) : {}),
      ...extraHeaders
    }

    const res = await request(url, {
      method: 'GET',
      headers,
      dispatcher: this.dispatcher ?? undefined,
      signal,
      headersTimeout: requestTimeout(this.config.timeout),
      bodyTimeout: requestTimeout(this.config.timeout)
    })

    const statusCode = res.statusCode
    this.answeredOrigins.add(parsed.origin)

    // Capture cookies (undici returns a plain string when there is only one)
    for (const raw of [res.headers['set-cookie'] ?? []].flat()) {
      try { this.cookieJar.setCookieSync(raw, url) } catch { /* skip */ }
    }

    // Redirects
    const location = res.headers.location
    if (statusCode >= 300 && statusCode < 400 && location) {
      const redirectUrl = new URL(Array.isArray(location) ? location[0] : location, url).toString()
      await res.body.dump()
      return this.performRequest(redirectUrl, extraHeaders, redirectCount + 1)
    }

    // Conditional request hit — nothing changed, nothing to buffer
    if (statusCode === 304) {
      res.body.destroy()
      return {
        data: Buffer.alloc(0),
        statusCode: 304,
        headers: {},
        contentType: '',
        finalUrl: url,
        notModified: true
      }
    }

    // Decompression pipeline
    const encodingHeader = res.headers['content-encoding']
    const encoding = String(encodingHeader ?? '').trim().toLowerCase()
    let stream: NodeJS.ReadableStream = res.body as unknown as NodeJS.ReadableStream
    const decoder =
      encoding === 'gzip' || encoding === 'x-gzip'
        ? createGunzip()
        : encoding === 'deflate'
          ? (await startsWithZlibHeader(res.body)) ? createInflate() : createInflateRaw()
          : encoding === 'br'
            ? createBrotliDecompress()
            : null
    if (decoder) {
      // pipe() does not forward errors: without this a dropped connection or a
      // timeout would leave the decoder waiting for data forever.
      res.body.on('error', (err) => decoder.destroy(err))
      stream = res.body.pipe(decoder)
    }

    const responseHeaders: Record<string, string> = {}
    for (const [key, value] of Object.entries(res.headers)) {
      responseHeaders[key.toLowerCase()] = Array.isArray(value) ? value.join(', ') : String(value ?? '')
    }

    // Reject oversized responses up front so their bytes never hit memory
    const contentLength = parseInt(responseHeaders['content-length'] || '0', 10)
    if (this.config.maxFileSize > 0 && contentLength > this.config.maxFileSize) {
      res.body.destroy()
      throw new NonRetryableError(`File exceeds max size: ${this.config.maxFileSize} bytes`)
    }

    // Large non-text responses stream straight to a temp file — the full
    // body never sits in memory. Text-like content always buffers (it is
    // parsed for link discovery afterwards).
    const contentTypeRaw = responseHeaders['content-type'] || ''
    if (contentLength > STREAM_THRESHOLD && !isTextContentType(contentTypeRaw)) {
      return await this.streamToFile(url, stream, {
        statusCode,
        totalSize: contentLength,
        responseHeaders,
        contentType: contentTypeRaw.split(';')[0].trim()
      })
    }

    return await new Promise<RawResponse>((resolve, reject) => {
      const chunks: Buffer[] = []
      let downloaded = 0
      let settled = false
      const totalSize = parseInt(responseHeaders['content-length'] || '0', 10)
      const maxSize = this.config.maxFileSize

      stream.on('data', (chunk: Buffer) => {
        downloaded += chunk.length
        if (maxSize > 0 && downloaded > maxSize) {
          settled = true
          reject(new NonRetryableError(`File exceeds max size: ${maxSize} bytes`))
          return
        }
        chunks.push(chunk)
        this.totalBytesDownloaded += chunk.length
        this.speedSamples.push({ bytes: this.totalBytesDownloaded, time: Date.now() })
        this.emit('download-progress', { url, downloaded, total: totalSize })
        this.applyDownloadSpeedThrottle(chunk.length, stream)
      })

      stream.on('end', () => {
        if (settled) return
        settled = true
        resolve({
          data: Buffer.concat(chunks),
          statusCode,
          headers: responseHeaders,
          finalUrl: url,
          contentType: (contentTypeRaw || '').split(';')[0].trim()
        })
      })

      stream.on('error', (err) => {
        if (settled) return
        settled = true
        reject(err instanceof Error ? err : new Error(String(err)))
      })
    })
  }

  /**
   * The http:// address of a site that does not answer over https://, or null
   * when https works or http does not help. Sends no cookies or login data.
   */
  async findHttpFallback(url: string): Promise<string | null> {
    const address = new URL(url)
    if (address.protocol !== 'https:' || this.answeredOrigins.has(address.origin)) return null
    address.protocol = 'http:'
    const controller = new AbortController()
    this.activeRequests.add(controller)
    try {
      const wait = Math.min(HTTP_CHECK_TIMEOUT, requestTimeout(this.config.timeout))
      const res = await request(address, {
        headers: { 'User-Agent': this.config.userAgent },
        dispatcher: this.dispatcher ?? undefined,
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(wait)])
      })
      res.body.on('error', () => {}).destroy()
      // Many sites only redirect to https:// here
      const location = [res.headers.location ?? []].flat()[0]
      if (location && new URL(location, address).protocol === 'https:') return null
      return res.statusCode < 400 || res.statusCode === 401 ? address.href : null
    } catch {
      return null
    } finally {
      this.activeRequests.delete(controller)
    }
  }

  async getBuffer(url: string): Promise<Buffer> {
    const cached = this.downloadedData.get(url)
    if (cached) {
      this.downloadedData.delete(url)
      return cached
    }
    const response = await this.performRequest(url, {}, 0)
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw new Error(`HTTP ${response.statusCode} for ${url}`)
    }
    return response.data
  }

  /** Drop a cached buffer that will never be consumed (memory hygiene). */
  discardBuffer(url: string): void {
    this.downloadedData.delete(url)
    const streamed = this.streamedFiles.get(url)
    if (streamed !== undefined) {
      this.streamedFiles.delete(url)
      unlink(streamed).catch(() => {})
    }
  }

  /**
   * Pop the temp file for a streamed (large binary) download, if any.
   * The caller takes ownership of the file and must move or delete it.
   */
  takeStreamedFile(url: string): string | null {
    const file = this.streamedFiles.get(url)
    if (file === undefined) return null
    this.streamedFiles.delete(url)
    return file
  }

  private errorResult(url: string, error: string): DownloadResult {
    return {
      url,
      localPath: '',
      statusCode: 0,
      contentType: '',
      size: 0,
      success: false,
      error,
      headers: {}
    }
  }

  /**
   * Stream a large binary body to a temp file. The crawler moves the file
   * into the output directory via FileStorage.saveFromFile, so the full
   * content never sits in memory.
   */
  private async streamToFile(
    url: string,
    stream: NodeJS.ReadableStream,
    meta: {
      statusCode: number
      totalSize: number
      responseHeaders: Record<string, string>
      contentType: string
    }
  ): Promise<RawResponse> {
    const tempPath = join(
      tmpdir(),
      `webscoop-dl-${process.pid}-${Date.now()}-${this.streamCounter++}.part`
    )

    return await new Promise<RawResponse>((resolve, reject) => {
      let settled = false
      let written = 0
      const maxSize = this.config.maxFileSize
      const out = createWriteStream(tempPath)

      const fail = (err: Error): void => {
        if (settled) return
        settled = true
        // Windows cannot delete a file that is still open
        out.once('close', () => unlink(tempPath).catch(() => {}))
        out.destroy()
        ;(stream as unknown as { destroy?: () => void }).destroy?.()
        reject(err)
      }

      stream.on('data', (chunk: Buffer) => {
        if (settled) return
        written += chunk.length
        this.totalBytesDownloaded += chunk.length
        this.speedSamples.push({ bytes: this.totalBytesDownloaded, time: Date.now() })
        this.emit('download-progress', { url, downloaded: written, total: meta.totalSize })
        this.applyDownloadSpeedThrottle(chunk.length, stream)
        if (maxSize > 0 && written > maxSize) {
          fail(new NonRetryableError(`File exceeds max size: ${maxSize} bytes`))
          return
        }
        // Respect backpressure: pause reads until the file catches up
        if (!out.write(chunk)) {
          this.hold(stream)
          out.once('drain', () => this.release(stream))
        }
      })

      stream.on('error', fail)
      out.on('error', fail)

      stream.on('end', () => {
        out.end()
      })

      out.on('finish', () => {
        if (settled) return
        settled = true
        resolve({
          data: Buffer.alloc(0),
          size: written,
          statusCode: meta.statusCode,
          headers: meta.responseHeaders,
          contentType: meta.contentType,
          finalUrl: url,
          file: tempPath
        })
      })
    })
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const wake = (): void => {
        clearTimeout(timer)
        this.delayWakers.delete(wake)
        resolve()
      }
      const timer = setTimeout(wake, Math.min(ms, MAX_TIMER_MS))
      this.delayWakers.add(wake)
    })
  }

  private hold(stream: NodeJS.ReadableStream): void {
    this.holds.set(stream, (this.holds.get(stream) ?? 0) + 1)
    stream.pause()
  }

  private release(stream: NodeJS.ReadableStream): void {
    const left = (this.holds.get(stream) ?? 1) - 1
    this.holds.set(stream, left)
    if (left <= 0) stream.resume()
  }

  /**
   * Global throughput limiter. Byte accounting is shared across streams, but
   * pause/resume state is per-stream so concurrent downloads cannot stall
   * each other's resume timers.
   */
  private applyDownloadSpeedThrottle(bytes: number, stream: NodeJS.ReadableStream): void {
    const limitKbps = Number(this.config.downloadSpeedLimit || 0)
    if (!Number.isFinite(limitKbps) || limitKbps <= 0) return

    const now = Date.now()
    const elapsed = now - this.throttleWindowStart
    if (elapsed >= 1000) {
      this.throttleWindowStart = now
      this.throttleBytesInWindow = 0
    }

    const limitBytesPerSec = Math.max(1, Math.round(limitKbps * 1024))
    this.throttleBytesInWindow += bytes

    const expectedElapsedMs = (this.throttleBytesInWindow / limitBytesPerSec) * 1000
    const actualElapsedMs = Math.max(0, Date.now() - this.throttleWindowStart)
    const waitMs = Math.ceil(expectedElapsedMs - actualElapsedMs)
    if (waitMs <= 0) return

    this.hold(stream)

    const timer = setTimeout(() => {
      this.release(stream)
      if (Date.now() - this.throttleWindowStart >= 1000) {
        this.throttleWindowStart = Date.now()
        this.throttleBytesInWindow = 0
      }
    }, waitMs)
    timer.unref?.()
  }
}
