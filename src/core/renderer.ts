import puppeteer, { type Browser, type CookieData, type Page } from 'puppeteer-core'
import { getAuthCookies, getAuthHeaders, isSameSiteHost, siteAddresses } from './downloader'
import { startProxyRelay, type ProxyRelay } from './proxy-relay'
import { requestTimeout, type CrawlConfig } from './types'

export interface CapturedApiResponse {
  url: string
  method: string
  status: number
  contentType: string
  body: string
}

export interface SkippedApiResponses {
  non2xx: number
  nonText: number
  duplicate: number
}

export interface RenderResult {
  html: string
  /** Address of the page after following redirects, also those of the page itself. */
  finalUrl: string
  /** Encoding of the page; scripts and styles without their own use it too. */
  charset?: string
  resources: string[]
  apiResponses: CapturedApiResponse[]
  skippedApiResponses: SkippedApiResponses
}

const COOKIE_ATTRIBUTE = /^(path|domain|expires|max-age|secure|httponly|samesite)$/i

/**
 * Build the Chromium launch arguments. The browser sandbox stays enabled by
 * default and is only disabled when the user opts in (root/Docker/restricted
 * Linux setups where Chromium cannot start with it).
 */
export function buildBrowserArgs(config: Pick<CrawlConfig, 'proxy' | 'chromiumNoSandbox'>): string[] {
  const args = [
    '--disable-dev-shm-usage',
    '--disable-gpu',
    '--disable-extensions',
    '--no-first-run'
  ]

  if (config.chromiumNoSandbox === true) {
    args.push('--no-sandbox', '--disable-setuid-sandbox')
  }

  if (config.proxy?.host) {
    const protocol = config.proxy.protocol || 'http'
    args.push(`--proxy-server=${protocol}://${config.proxy.host}:${config.proxy.port}`)
  }

  return args
}

/** Only text-like XHR/fetch payloads are worth saving as static snapshots. */
export function isCapturableApiContentType(contentType: string): boolean {
  const mime = contentType.split(';')[0].trim().toLowerCase()
  if (!mime) return false
  return (
    mime === 'application/json' ||
    mime.endsWith('+json') ||
    mime.startsWith('text/') ||
    mime === 'application/xml' ||
    mime.endsWith('+xml') ||
    mime.includes('javascript') ||
    mime === 'application/x-www-form-urlencoded'
  )
}

function hostOf(url: string): string {
  return URL.canParse(url) ? new URL(url).hostname : ''
}

/** POST answers must not stand in for what a GET of the same address returns. */
export function preferGetResponses(responses: CapturedApiResponse[]): CapturedApiResponse[] {
  const readable = new Set(responses.filter((r) => r.method === 'GET').map((r) => r.url))
  return responses.filter((r) => r.method === 'GET' || !readable.has(r.url))
}

/** Longest wait for a page to finish its requests. */
const IDLE_TIMEOUT = 20_000

/**
 * Chromium wraps images, JSON and text in a viewer page of its own, which must
 * not be saved in their place. 404 pages are kept: single-page apps on static
 * hosts deliver their real content with that status.
 */
export function isRenderedPage(status: number, contentType = ''): boolean {
  if (status === 401 || status === 429 || status >= 500) return false
  return !contentType || /^\s*(text\/html|application\/xhtml\+xml)/i.test(contentType)
}

export class JsRenderer {
  private browser: Browser | null = null
  private proxyRelay: ProxyRelay | null = null
  private chromiumPath = ''
  private cookieHeader = ''
  private userAgent = ''
  private captureAjax = false
  /** Credential headers (lower-case names) and the only host they are sent to. */
  private authHeaders: Record<string, string> = {}
  private authHost = ''
  private timeout = 30_000
  /** Hosts that got the cookies; the site may have renewed them since. */
  private sessions = new Map<string, Promise<void>>()

  async launch(config: CrawlConfig, siteUrl = ''): Promise<void> {
    // Carry the crawl's identity + auth session into the headless browser so
    // login-protected and SPA pages render as the real user sees them.
    this.userAgent = config.userAgent || ''
    this.cookieHeader = getAuthCookies(config)
    this.timeout = requestTimeout(config.timeout)
    this.sessions.clear()
    this.captureAjax = config.captureAjax === true
    this.authHeaders = Object.fromEntries(
      Object.entries(getAuthHeaders(config)).map(([name, value]) => [name.toLowerCase(), value])
    )
    this.authHost = hostOf(siteUrl)

    // Prefer a user-configured Chromium path; fall back to auto-detection.
    this.chromiumPath = await this.resolveChromiumPath(config)
    if (!this.chromiumPath) {
      throw new Error('No Chromium/Chrome installation found. Enable JS rendering in settings with a valid Chromium path.')
    }

    try {
      const args = buildBrowserArgs({ ...config, proxy: await this.withProxyLogin(config.proxy) })
      this.browser = await puppeteer.launch({
        executablePath: this.chromiumPath,
        headless: true,
        args
      })
    } catch (err) {
      await this.close()
      const message = err instanceof Error ? err.message : String(err)
      if (config.chromiumNoSandbox !== true && /sandbox|running as root|suid/i.test(message)) {
        throw new Error(
          `${message} — Chromium's sandbox could not start. If you run as root, in Docker, or on a restricted Linux system, disable the Chromium sandbox in Settings.`,
          { cause: err }
        )
      }
      throw err
    }
  }

  /**
   * Returns null when the address is not a page (image, JSON, download) or the
   * server failed; the caller then downloads it as it is.
   * `sendCookies` must be false for pages of other sites.
   */
  async render(url: string, waitTime: number, sendCookies = true): Promise<RenderResult | null> {
    if (!this.browser) {
      throw new Error('JS renderer is not started')
    }

    let page: Page | null = null
    const interceptedResources: string[] = []
    const capturedResponses: CapturedApiResponse[] = []
    const skippedApiResponses: SkippedApiResponses = { non2xx: 0, nonText: 0, duplicate: 0 }
    const seenResponses = new Set<string>()
    const pendingResponseTasks: Promise<void>[] = []
    let navigationStatus: number | undefined

    try {
      page = await this.browser.newPage()

      // Share auth cookies + User-Agent before navigating
      await this.applySession(page, url, sendCookies)

      // An open alert() would block the page forever
      page.on('dialog', (dialog) => void dialog.dismiss().catch(() => {}))

      // Chrome fails with ERR_INVALID_AUTH_CREDENTIALS on a 401 or 407 page;
      // keep the response status so both cases can be told apart.
      const mainFrame = page.mainFrame()
      page.on('response', (res) => {
        if (res.request().isNavigationRequest() && res.frame() === mainFrame) {
          navigationStatus = res.status()
        }
      })

      // Intercept network requests to capture dynamically loaded resources
      await page.setRequestInterception(true)
      page.on('request', (req) => {
        const resourceUrl = req.url()
        const type = req.resourceType()
        if (['image', 'stylesheet', 'script', 'font', 'media'].includes(type)) {
          interceptedResources.push(resourceUrl)
        }
        req.continue(this.withAuth(resourceUrl, req.headers()))
      })

      // Optionally snapshot XHR/fetch API responses as static data
      if (this.captureAjax) {
        page.on('response', (res) => {
          const resourceType = res.request().resourceType()
          if (resourceType !== 'xhr' && resourceType !== 'fetch') return
          const responseUrl = res.url()
          if (!responseUrl) return
          const method = res.request().method().toUpperCase()
          const key = `${method} ${responseUrl}`
          if (seenResponses.has(key)) {
            skippedApiResponses.duplicate++
            return
          }
          const status = res.status()
          if (status < 200 || status >= 300) {
            skippedApiResponses.non2xx++
            return
          }
          const contentType = res.headers()['content-type'] || ''
          if (!isCapturableApiContentType(contentType)) {
            skippedApiResponses.nonText++
            return
          }
          seenResponses.add(key)
          pendingResponseTasks.push(
            res
              .text()
              .then((body) => {
                if (body.length > 0) {
                  capturedResponses.push({ url: responseUrl, method, status, contentType, body })
                }
              })
              .catch(() => {})
          )
        })
      }

      // Navigate
      const response = await page
        .goto(url, {
          waitUntil: 'domcontentloaded',
          timeout: this.timeout
        })
        .catch((err: Error) => {
          // Chromium starts a download instead of showing a page
          if (/net::ERR_ABORTED/.test(err.message)) return 'download' as const
          if (/net::ERR_INVALID_AUTH_CREDENTIALS/.test(err.message)) {
            if (navigationStatus === 407) {
              throw new Error('The proxy rejected the user name or password (HTTP 407)')
            }
            if (navigationStatus === 401) return 'login' as const
          }
          throw err
        })
      if (response === 'download' || response === 'login') return null
      if (response?.status() === 407) {
        throw new Error('The proxy rejected the user name or password (HTTP 407)')
      }
      if (response && !isRenderedPage(response.status(), response.headers()['content-type'])) {
        return null
      }

      // Pages that poll their server never become idle; save them as they are
      await page.waitForNetworkIdle({ idleTime: 500, timeout: IDLE_TIMEOUT }).catch(() => {})

      // Extra wait for JS rendering
      if (waitTime > 0) {
        await page.evaluate(
          (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
          waitTime
        )
      }

      // Scroll to bottom to trigger lazy-loaded content
      await this.autoScroll(page)

      // Wait a bit more after scrolling
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 1000)))

      // Get rendered HTML (wait for any in-flight AJAX snapshots first)
      await Promise.allSettled(pendingResponseTasks)
      const html = await page.content()

      // A <meta> refresh loads another page after goto() has finished. This
      // entry names the loaded document, also after history.pushState().
      const loaded = await page
        .evaluate(() => ({
          address: performance.getEntriesByType('navigation')[0]?.name ?? '',
          charset: document.characterSet
        }))
        .catch(() => null)
      const address = loaded && /^https?:/i.test(loaded.address) ? loaded.address.split('#')[0] : null

      return {
        html,
        finalUrl: address ?? (response?.url() || url),
        charset: loaded?.charset,
        resources: [...new Set(interceptedResources)],
        apiResponses: preferGetResponses(capturedResponses),
        skippedApiResponses
      }
    } finally {
      if (page) await page.close().catch(() => {})
    }
  }

  /** Proxy for the browser: a local relay when the real one needs a login. */
  private async withProxyLogin(proxy: CrawlConfig['proxy']): Promise<CrawlConfig['proxy']> {
    if (!proxy?.host || !proxy.username || proxy.protocol === 'socks5') return proxy
    this.proxyRelay = await startProxyRelay(proxy)
    return { host: '127.0.0.1', port: this.proxyRelay.port, protocol: 'http' }
  }

  /** Add the credentials for the project's host; a redirect must not carry them on. */
  private withAuth(
    url: string,
    headers: Record<string, string>
  ): { headers?: Record<string, string> } {
    const names = Object.keys(this.authHeaders)
    if (names.length === 0) return {}
    if (isSameSiteHost(hostOf(url), this.authHost)) return { headers: { ...headers, ...this.authHeaders } }
    const kept = Object.entries(headers).filter(
      ([name, value]) => this.authHeaders[name.toLowerCase()] !== value
    )
    return kept.length < Object.keys(headers).length ? { headers: Object.fromEntries(kept) } : {}
  }

  private async applySession(page: Page, url: string, sendCookies: boolean): Promise<void> {
    if (this.userAgent) {
      await page.setUserAgent(this.userAgent).catch(() => {})
    }
    if (!this.cookieHeader || !sendCookies) return
    // The page may redirect to www. or back
    await Promise.all(
      siteAddresses(url).map((address) => {
        const host = hostOf(address)
        if (!this.sessions.has(host)) this.sessions.set(host, this.setCookies(page, address))
        return this.sessions.get(host)
      })
    )
  }

  private async setCookies(page: Page, url: string): Promise<void> {
    const hostname = hostOf(url)

    // Accepts browser-style pairs ("sid=x; theme=dark") and raw Set-Cookie
    // lines; attribute fragments are skipped.
    const cookies: CookieData[] = []
    for (const part of this.cookieHeader.split(/[;\r\n]+/)) {
      const frag = part.replace(/^\s*set-cookie\s*:/i, '')
      const eq = frag.indexOf('=')
      if (eq <= 0) continue
      const name = frag.slice(0, eq).trim()
      if (!name || COOKIE_ATTRIBUTE.test(name)) continue
      const secure = new URL(url).protocol === 'https:'
      cookies.push({ name, value: frag.slice(eq + 1).trim(), domain: hostname, path: '/', secure })
    }
    // One by one: the browser refuses all of them when one is not valid
    for (const cookie of cookies) {
      await page.browserContext().setCookie(cookie).catch(() => {})
    }
  }

  async close(): Promise<void> {
    const browser = this.browser
    this.browser = null
    await browser?.close().catch(() => {})
    this.proxyRelay?.close()
    this.proxyRelay = null
  }

  private async autoScroll(page: Page): Promise<void> {
    await page.evaluate(async () => {
      await new Promise<void>((resolve) => {
        let totalHeight = 0
        const distance = 300
        const maxScrolls = 50
        let scrollCount = 0

        const timer = setInterval(() => {
          const scrollHeight = document.body.scrollHeight
          window.scrollBy(0, distance)
          totalHeight += distance
          scrollCount++

          if (totalHeight >= scrollHeight || scrollCount >= maxScrolls) {
            clearInterval(timer)
            window.scrollTo(0, 0) // scroll back to top
            resolve()
          }
        }, 100)
      })
    })
  }

  static async findChromiumPath(): Promise<string> {
    const renderer = new JsRenderer()
    return renderer.findChromium()
  }

  private async resolveChromiumPath(config: CrawlConfig): Promise<string> {
    if (config.chromiumPath) {
      const { existsSync } = await import('node:fs')
      if (existsSync(config.chromiumPath)) {
        return config.chromiumPath
      }
    }
    return this.findChromium()
  }

  private async findChromium(): Promise<string> {
    const { execSync } = await import('node:child_process')
    const { existsSync } = await import('node:fs')
    const { join } = await import('node:path')
    const { platform, env } = await import('node:process')

    const candidates: string[] = []

    if (platform === 'win32') {
      const programFiles = env['PROGRAMFILES'] || 'C:\\Program Files'
      const programFilesX86 = env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)'
      const localAppData = env['LOCALAPPDATA'] || ''
      candidates.push(
        join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        join(programFiles, 'Chromium', 'Application', 'chrome.exe'),
        join(localAppData, 'Chromium', 'Application', 'chrome.exe'),
        join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
      )
    } else if (platform === 'darwin') {
      candidates.push(
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/Applications/Chromium.app/Contents/MacOS/Chromium',
        '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
      )
    } else {
      // Linux
      candidates.push(
        '/usr/bin/google-chrome',
        '/usr/bin/google-chrome-stable',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
        '/snap/bin/chromium',
        '/usr/bin/microsoft-edge'
      )
      // Try which
      try {
        const path = execSync('which google-chrome || which chromium || which chromium-browser', {
          encoding: 'utf-8'
        }).trim()
        if (path) candidates.unshift(path)
      } catch { /* ignore */ }
    }

    for (const candidate of candidates) {
      if (existsSync(candidate)) return candidate
    }

    return ''
  }
}
