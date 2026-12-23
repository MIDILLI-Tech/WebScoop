import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import { Crawler } from '../crawler'
import { StateManager } from '../state-manager'
import { defaultCrawlConfig, defaultStats, type CrawlProject, type CrawlConfig } from '../types'
import { WarcWriter, getWarcPath } from '../warc-writer'
import { parseHttpResponse, readWarcFile } from './warc-test-utils'

const PIXEL = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489', 'hex')
const FAVICON = Buffer.from('00000100010001010000010018000000000000000000', 'hex')
const BIG_SIZE = 8 * 1024 * 1024 + 2048
const BIG_BODY = Buffer.alloc(BIG_SIZE, 0x41) // 'A'
const PAGE2_RAW = Buffer.from(
  '<html><body><p>caf\xe9</p><a href="/">Home</a></body></html>',
  'latin1'
)

interface TestServerOptions {
  big?: boolean
  /** Add a link to /index.html while the start page is / (same page). */
  indexAlias?: boolean
  /** When set, every request answers with this HTTP status. */
  forceStatus?: number
}

interface TestServer {
  url: string
  hits: string[]
  setRootVersion(version: string): void
  close(): Promise<void>
}

async function startTestServer(options: TestServerOptions = {}): Promise<TestServer> {
  let rootVersion = 'v1'
  const hits: string[] = []

  const server = createServer((req, res) => {
    const pathname = new URL(req.url || '/', 'http://localhost').pathname
    hits.push(pathname)

    if (options.forceStatus) {
      res.writeHead(options.forceStatus, { 'content-type': 'text/plain' })
      res.end('error page')
      return
    }

    if (pathname === '/') {
      const etag = `"${rootVersion}"`
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { etag })
        res.end()
        return
      }
      const bigLink = options.big ? '<a href="/big.bin">Big</a>' : ''
      const indexLink = options.indexAlias ? '<a href="/index.html">Home</a>' : ''
      const html =
        '<!doctype html><html><head>' +
        '<link rel="stylesheet" href="/style.css">' +
        '<script src="/app.js"></script>' +
        `</head><body><h1>${rootVersion}</h1>` +
        '<a href="/page2.html">Next</a><img src="/pixel.png">' +
        `${indexLink}${bigLink}</body></html>`
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        etag,
        'set-cookie': 'sid=top-secret; Path=/; HttpOnly'
      })
      res.end(html)
      return
    }

    if (pathname === '/style.css') {
      const etag = '"css1"'
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { etag })
        res.end()
        return
      }
      res.writeHead(200, { 'content-type': 'text/css; charset=utf-8', etag })
      res.end("body { background: url('/pixel.png'); }")
      return
    }

    if (pathname === '/app.js') {
      res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' })
      res.end('console.log("fixture")')
      return
    }

    if (pathname === '/pixel.png') {
      res.writeHead(200, { 'content-type': 'image/png' })
      res.end(PIXEL)
      return
    }

    if (pathname === '/favicon.ico') {
      res.writeHead(200, { 'content-type': 'image/x-icon' })
      res.end(FAVICON)
      return
    }

    if (pathname === '/page2.html') {
      const acceptsGzip = String(req.headers['accept-encoding'] || '').includes('gzip')
      if (acceptsGzip) {
        const gz = gzipSync(PAGE2_RAW)
        res.writeHead(200, {
          'content-type': 'text/html; charset=iso-8859-1',
          'content-encoding': 'gzip',
          'content-length': String(gz.length)
        })
        res.end(gz)
      } else {
        res.writeHead(200, {
          'content-type': 'text/html; charset=iso-8859-1',
          'content-length': String(PAGE2_RAW.length)
        })
        res.end(PAGE2_RAW)
      }
      return
    }

    if (pathname === '/big.bin' && options.big) {
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-length': String(BIG_BODY.length)
      })
      res.end(BIG_BODY)
      return
    }

    res.writeHead(404, { 'content-type': 'text/plain' })
    res.end('not found')
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${address.port}`,
    hits,
    setRootVersion: (version) => {
      rootVersion = version
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

function makeProject(
  url: string,
  outputDir: string,
  configOverrides: Partial<CrawlConfig> = {}
): CrawlProject {
  const now = new Date().toISOString()
  return {
    id: 'warc-test',
    name: 'WARC test',
    url,
    outputDir,
    status: 'idle',
    config: {
      ...defaultCrawlConfig(),
      maxDepth: 2,
      concurrency: 3,
      requestDelay: 0,
      respectRobotsTxt: false,
      ...configOverrides
    },
    stats: defaultStats(),
    createdAt: now,
    updatedAt: now
  }
}

async function runCrawl(
  project: CrawlProject,
  sm: StateManager
): Promise<{ crawler: Crawler; logs: Array<{ level: string; message: string }> }> {
  const logs: Array<{ level: string; message: string }> = []
  const crawler = new Crawler(project, sm)
  crawler.on('log', (entry: { level: string; message: string }) => logs.push(entry))
  await crawler.start()
  return { crawler, logs }
}

function digest(buffer: Buffer): string {
  return `sha1:${createHash('sha1').update(buffer).digest('base64')}`
}

describe('Crawler WARC export', () => {
  it('mirrors the site and writes a WARC archive with original responses', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'webscoop-crawler-warc-'))
    const server = await startTestServer({ big: true })
    const sm = new StateManager(join(dir, 'state.db'))
    const outputDir = join(dir, 'mirror')
    try {
      const project = makeProject(server.url, outputDir, { exportWarc: true })
      const { crawler, logs } = await runCrawl(project, sm)
      const stats = crawler.getStats()

      expect(stats.failedUrls).toBe(0)
      expect(stats.filesDownloaded).toBe(7)

      const warcPath = getWarcPath(outputDir)
      expect(warcPath).toBe(join(dir, 'mirror.warc.gz'))
      expect(existsSync(warcPath)).toBe(true)
      // The archive must not pollute the mirrored folder tree.
      expect(existsSync(join(outputDir, 'mirror.warc.gz'))).toBe(false)

      const { records } = readWarcFile(warcPath)
      expect(records[0].headers['WARC-Type']).toBe('warcinfo')
      const responses = records.filter((r) => r.headers['WARC-Type'] === 'response')
      // One response record per saved file
      expect(responses).toHaveLength(stats.filesDownloaded)

      for (const record of responses) {
        expect(record.headers['Content-Type']).toBe('application/http; msgtype=response')
        expect(record.headers['WARC-Block-Digest']).toBe(digest(record.block))
        const http = parseHttpResponse(record.block)
        expect(record.headers['WARC-Payload-Digest']).toBe(digest(http.body))
        expect(http.headers['content-length']).toBe(String(http.body.length))
        expect(http.headers['content-encoding']).toBeUndefined()
        expect(http.headers['transfer-encoding']).toBeUndefined()
        expect(http.headers['set-cookie']).toBeUndefined()
      }

      const pageUrl = `${server.url}/`
      const byUrl = new Map(responses.map((r) => [r.headers['WARC-Target-URI'], r]))
      expect([...byUrl.keys()].sort()).toEqual(
        [
          pageUrl,
          `${server.url}/app.js`,
          `${server.url}/big.bin`,
          `${server.url}/favicon.ico`,
          `${server.url}/page2.html`,
          `${server.url}/pixel.png`,
          `${server.url}/style.css`
        ].sort()
      )

      const hostDir = join(outputDir, '127.0.0.1')

      // Home page: WARC keeps the original server HTML and headers ...
      const homeRecord = byUrl.get(pageUrl)!
      const homeHttp = parseHttpResponse(homeRecord.block)
      const homeWarcHtml = homeHttp.body.toString('utf-8')
      expect(homeHttp.statusCode).toBe(200)
      expect(homeHttp.headers['content-type']).toBe('text/html; charset=utf-8')
      expect(homeHttp.headers.etag).toBe('"v1"')
      expect(homeWarcHtml).toContain('<h1>v1</h1>')
      expect(homeWarcHtml).toContain('href="/style.css"')
      expect(homeWarcHtml).toContain('src="/app.js"')
      expect(homeWarcHtml).not.toContain('./style.css')

      // ... while the local offline copy still has rewritten relative links.
      const homeLocal = readFileSync(join(hostDir, 'index.html'), 'utf-8')
      expect(homeLocal).toContain('href="./style.css"')
      expect(homeLocal).toContain('src="./app.js"')
      expect(homeLocal).not.toContain('href="/style.css"')
      expect(homeLocal).toContain('<h1>v1</h1>')

      // CSS keeps original url() in the archive, rewritten locally.
      const cssHttp = parseHttpResponse(byUrl.get(`${server.url}/style.css`)!.block)
      expect(cssHttp.body.toString('utf-8')).toContain("url('/pixel.png')")
      expect(readFileSync(join(hostDir, 'style.css'), 'utf-8')).toContain("url('./pixel.png')")

      // Gzipped legacy-charset page: WARC stores the decoded, original
      // (iso-8859-1) bytes; the local page is normalized to UTF-8.
      const page2Http = parseHttpResponse(byUrl.get(`${server.url}/page2.html`)!.block)
      expect(page2Http.headers['content-type']).toBe('text/html; charset=iso-8859-1')
      expect(page2Http.body.equals(PAGE2_RAW)).toBe(true)
      expect(page2Http.body.includes(Buffer.from([0x63, 0x61, 0x66, 0xe9]))).toBe(true)
      expect(page2Http.body.toString('utf-8')).not.toContain('café')
      const page2Local = readFileSync(join(hostDir, 'page2.html'), 'utf-8')
      expect(page2Local).toContain('café')
      expect(page2Local).toContain('href="./index.html"')
      expect(page2Http.body.toString('latin1')).toContain('href="/"')

      // Binary asset preserved byte for byte.
      const pixelHttp = parseHttpResponse(byUrl.get(`${server.url}/pixel.png`)!.block)
      expect(pixelHttp.body.equals(PIXEL)).toBe(true)
      expect(readFileSync(join(hostDir, 'pixel.png')).equals(PIXEL)).toBe(true)

      // Large streamed download (temp file -> mirror) is archived too.
      const bigHttp = parseHttpResponse(byUrl.get(`${server.url}/big.bin`)!.block)
      expect(bigHttp.headers['content-type']).toBe('application/octet-stream')
      expect(bigHttp.body.length).toBe(BIG_SIZE)
      expect(bigHttp.body[0]).toBe(0x41)
      expect(bigHttp.body[bigHttp.body.length - 1]).toBe(0x41)
      expect(statSync(join(hostDir, 'big.bin')).size).toBe(BIG_SIZE)

      expect(crawler.getWarcResult()).toMatchObject({
        status: 'saved',
        path: warcPath,
        responses: stats.filesDownloaded
      })

      expect(
        logs.some(
          (entry) =>
            entry.level === 'info' &&
            entry.message.includes('WARC archive saved:') &&
            entry.message.includes(warcPath)
        )
      ).toBe(true)
    } finally {
      sm.close()
      await server.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)

  it('archives directory index aliases so links to /index.html replay offline', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'webscoop-crawler-warc-'))
    const server = await startTestServer({ indexAlias: true })
    const sm = new StateManager(join(dir, 'state.db'))
    const outputDir = join(dir, 'mirror')
    try {
      const project = makeProject(server.url, outputDir, { exportWarc: true })
      const { crawler } = await runCrawl(project, sm)
      expect(crawler.getStats().failedUrls).toBe(0)
      // /index.html normalizes to /, so it is not downloaded a second time.
      expect(server.hits).not.toContain('/index.html')
      expect(crawler.getStats().filesDownloaded).toBe(6)

      const { records } = readWarcFile(getWarcPath(outputDir))
      const responses = records.filter((r) => r.headers['WARC-Type'] === 'response')
      expect(responses).toHaveLength(6)
      const home = responses.find((r) => r.headers['WARC-Target-URI'] === `${server.url}/`)!
      expect(home).toBeDefined()

      const revisit = records.find(
        (r) =>
          r.headers['WARC-Type'] === 'revisit' &&
          r.headers['WARC-Target-URI'] === `${server.url}/index.html`
      )
      expect(revisit).toBeDefined()
      expect(revisit!.headers['WARC-Profile']).toBe(
        'http://netpreserve.org/warc/1.1/revisit/identical-payload-digest'
      )
      expect(revisit!.headers['WARC-Refers-To-Target-URI']).toBe(`${server.url}/`)
      expect(revisit!.headers['WARC-Refers-To']).toBe(home.headers['WARC-Record-ID'])
      expect(revisit!.headers['WARC-Refers-To-Date']).toBe(home.headers['WARC-Date'])
      expect(revisit!.headers['WARC-Date']).toBe(home.headers['WARC-Date'])
      expect(revisit!.headers['WARC-Payload-Digest']).toBe(home.headers['WARC-Payload-Digest'])
      expect(revisit!.headers['WARC-Block-Digest']).toBe(digest(revisit!.block))
      expect(Number(revisit!.headers['Content-Length'])).toBe(revisit!.block.length)
      const http = parseHttpResponse(revisit!.block)
      expect(http.statusCode).toBe(200)
      expect(http.headers['content-type']).toBe('text/html; charset=utf-8')
      expect(http.headers['content-length']).toBe(String(parseHttpResponse(home.block).body.length))
      expect(http.body.length).toBe(0)
    } finally {
      sm.close()
      await server.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)

  it('does not create a WARC archive unless exportWarc is enabled', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'webscoop-crawler-warc-'))
    const server = await startTestServer()
    const sm = new StateManager(join(dir, 'state.db'))
    const outputDir = join(dir, 'mirror')
    try {
      const project = makeProject(server.url, outputDir)
      expect(project.config.exportWarc).toBe(false)
      const { crawler, logs } = await runCrawl(project, sm)
      expect(crawler.getStats().failedUrls).toBe(0)
      expect(crawler.getStats().filesDownloaded).toBe(6)
      expect(existsSync(join(outputDir, '127.0.0.1', 'index.html'))).toBe(true)
      expect(existsSync(getWarcPath(outputDir))).toBe(false)
      expect(logs.some((entry) => /WARC/i.test(entry.message))).toBe(false)
    } finally {
      sm.close()
      await server.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)

  it('appends new captures on incremental runs and truncates on a fresh crawl', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'webscoop-crawler-warc-'))
    const server = await startTestServer()
    const sm = new StateManager(join(dir, 'state.db'))
    const outputDir = join(dir, 'mirror')
    try {
      const baseProject = makeProject(server.url, outputDir, {
        exportWarc: true,
        maxDepth: 1,
        concurrency: 2
      })
      // URL state has a foreign key to the project row, as in the real app.
      sm.createProject(baseProject)
      const warcPath = getWarcPath(outputDir)
      const pageUrl = `${server.url}/`

      // 1) Fresh crawl: 6 files (home, css, js, pixel, page2, favicon)
      await runCrawl(baseProject, sm)
      let parsed = readWarcFile(warcPath)
      const firstResponses = parsed.records.filter((r) => r.headers['WARC-Type'] === 'response')
      expect(firstResponses).toHaveLength(6)
      expect(parsed.records.filter((r) => r.headers['WARC-Type'] === 'warcinfo')).toHaveLength(1)

      // 2) Incremental run: home changed, style.css is unchanged (304).
      server.setRootVersion('v2')
      const incrementalProject: CrawlProject = {
        ...baseProject,
        schedule: { enabled: false, cron: '', incrementalOnly: true }
      }
      const incremental = await runCrawl(incrementalProject, sm)
      expect(incremental.crawler.getStats().filesDownloaded).toBe(5)
      expect(server.hits.filter((hit) => hit === '/style.css').length).toBe(2)
      parsed = readWarcFile(warcPath)
      let responses = parsed.records.filter((r) => r.headers['WARC-Type'] === 'response')
      // Old home + css + js + pixel + page2 + favicon, then the new home, js,
      // pixel, page2 and favicon.
      expect(responses).toHaveLength(11)
      expect(parsed.records.filter((r) => r.headers['WARC-Type'] === 'warcinfo')).toHaveLength(1)
      const homeRecords = responses.filter((r) => r.headers['WARC-Target-URI'] === pageUrl)
      expect(homeRecords).toHaveLength(2)
      expect(parseHttpResponse(homeRecords[0].block).body.toString('utf-8')).toContain('<h1>v1</h1>')
      expect(parseHttpResponse(homeRecords[1].block).body.toString('utf-8')).toContain('<h1>v2</h1>')
      // 304 responses are not archived again.
      expect(
        responses.filter((r) => r.headers['WARC-Target-URI'] === `${server.url}/style.css`)
      ).toHaveLength(1)

      // 3) Fresh full crawl again: the archive is replaced, not appended.
      const freshProject: CrawlProject = {
        ...baseProject,
        schedule: { enabled: false, cron: '', incrementalOnly: false }
      }
      await runCrawl(freshProject, sm)
      parsed = readWarcFile(warcPath)
      responses = parsed.records.filter((r) => r.headers['WARC-Type'] === 'response')
      expect(responses).toHaveLength(6)
      expect(parsed.records.filter((r) => r.headers['WARC-Type'] === 'warcinfo')).toHaveLength(1)
      const freshHome = responses.filter((r) => r.headers['WARC-Target-URI'] === pageUrl)
      expect(freshHome).toHaveLength(1)
      expect(parseHttpResponse(freshHome[0].block).body.toString('utf-8')).toContain('<h1>v2</h1>')
      const allBlocks = parsed.records.map((r) => r.block.toString('latin1')).join('')
      expect(allBlocks).not.toContain('<h1>v1</h1>')
    } finally {
      sm.close()
      await server.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)

  it('does not leave an empty WARC file when no files are captured', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'webscoop-crawler-warc-'))
    const server = await startTestServer({ forceStatus: 404 })
    const sm = new StateManager(join(dir, 'state.db'))
    const outputDir = join(dir, 'mirror')
    try {
      const project = makeProject(server.url, outputDir, { exportWarc: true })
      const { crawler, logs } = await runCrawl(project, sm)
      expect(crawler.getStats().downloadedUrls).toBe(0)
      expect(crawler.getStats().failedUrls).toBeGreaterThan(0)
      expect(existsSync(getWarcPath(outputDir))).toBe(false)
      expect(crawler.getWarcResult()).toMatchObject({ status: 'empty', responses: 0 })
      expect(logs.some((entry) => entry.message.includes('WARC archive not created'))).toBe(true)
    } finally {
      sm.close()
      await server.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)

  it('continues the mirror when the WARC archive cannot be opened', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'webscoop-crawler-warc-'))
    const server = await startTestServer()
    const sm = new StateManager(join(dir, 'state.db'))
    const outputDir = join(dir, 'mirror')
    try {
      // Put a directory where the archive file should be created.
      mkdirSync(getWarcPath(outputDir), { recursive: true })
      const project = makeProject(server.url, outputDir, { exportWarc: true })
      const { crawler, logs } = await runCrawl(project, sm)
      expect(crawler.getStats().failedUrls).toBe(0)
      expect(crawler.getStats().filesDownloaded).toBe(6)
      expect(existsSync(join(outputDir, '127.0.0.1', 'index.html'))).toBe(true)
      expect(logs.some((entry) => entry.message.includes('WARC archive could not be opened'))).toBe(
        true
      )
      expect(crawler.getWarcResult()).toMatchObject({ status: 'failed', responses: 0 })
    } finally {
      sm.close()
      await server.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)

  it('appends to an existing archive when resuming pending URLs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'webscoop-crawler-warc-'))
    const server = await startTestServer()
    const sm = new StateManager(join(dir, 'state.db'))
    const outputDir = join(dir, 'mirror')
    try {
      const project = makeProject(server.url, outputDir, {
        exportWarc: true,
        maxDepth: 1,
        concurrency: 2
      })
      sm.createProject(project)
      const warcPath = getWarcPath(outputDir)

      // Archive created by an earlier run ...
      const earlier = new WarcWriter({ filePath: warcPath })
      await earlier.open()
      await earlier.addResponse({
        url: `${server.url}/earlier`,
        statusCode: 200,
        headers: { 'content-type': 'text/plain' },
        body: 'earlier capture'
      })
      await earlier.close()

      // ... and a pending URL left behind by an interrupted crawl.
      sm.addUrl(project.id, `${server.url}/`, null, 0)

      const { crawler, logs } = await runCrawl(project, sm)
      expect(crawler.getStats().filesDownloaded).toBe(6)
      expect(logs.some((entry) => entry.message.includes('Resuming: 1 pending URLs'))).toBe(true)
      expect(crawler.getWarcResult()).toMatchObject({ status: 'saved', responses: 6 })

      const { records } = readWarcFile(warcPath)
      expect(records.filter((r) => r.headers['WARC-Type'] === 'warcinfo')).toHaveLength(1)
      const responses = records.filter((r) => r.headers['WARC-Type'] === 'response')
      expect(responses).toHaveLength(7)
      const uris = responses.map((r) => r.headers['WARC-Target-URI'])
      expect(uris).toContain(`${server.url}/earlier`)
      expect(uris).toContain(`${server.url}/`)
    } finally {
      sm.close()
      await server.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)

  it('keeps mirroring when a WARC write fails mid-crawl', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'webscoop-crawler-warc-'))
    const server = await startTestServer()
    const sm = new StateManager(join(dir, 'state.db'))
    const outputDir = join(dir, 'mirror')
    const originalAddResponse = WarcWriter.prototype.addResponse
    let writes = 0
    const spy = vi
      .spyOn(WarcWriter.prototype, 'addResponse')
      .mockImplementation(function (this: WarcWriter, input: Parameters<WarcWriter['addResponse']>[0]) {
        writes++
        if (writes === 2) return Promise.reject(new Error('simulated disk full'))
        return originalAddResponse.call(this, input)
      })
    try {
      const project = makeProject(server.url, outputDir, {
        exportWarc: true,
        maxDepth: 1,
        concurrency: 1
      })
      const { crawler, logs } = await runCrawl(project, sm)

      expect(crawler.getStats().failedUrls).toBe(0)
      expect(crawler.getStats().filesDownloaded).toBe(6)
      expect(existsSync(join(outputDir, '127.0.0.1', 'index.html'))).toBe(true)
      expect(
        logs.some(
          (entry) => entry.level === 'warn' && entry.message.includes('WARC export stopped')
        )
      ).toBe(true)
      expect(
        logs.some(
          (entry) => entry.level === 'warn' && entry.message.includes('WARC archive incomplete')
        )
      ).toBe(true)
      expect(crawler.getWarcResult()).toMatchObject({
        status: 'failed',
        responses: 1,
        error: 'simulated disk full'
      })

      // The partial archive is closed cleanly and stays a valid WARC file.
      const warcPath = getWarcPath(outputDir)
      const { records } = readWarcFile(warcPath)
      expect(records.filter((r) => r.headers['WARC-Type'] === 'warcinfo')).toHaveLength(1)
      expect(records.filter((r) => r.headers['WARC-Type'] === 'response')).toHaveLength(1)
    } finally {
      spy.mockRestore()
      sm.close()
      await server.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)
})
