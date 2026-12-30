import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { randomBytes } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Crawler } from '../crawler'
import { StateManager } from '../state-manager'
import { defaultCrawlConfig, defaultStats, type CrawlConfig, type CrawlProject } from '../types'

let dir: string
let sm: StateManager
let port: number
let hits: string[]
let handler: (path: string, res: ServerResponse, req: IncomingMessage) => void
let closeServer: () => Promise<void>

beforeEach(async () => {
  hits = []
  const server = createServer((req, res) => {
    const path = req.url || '/'
    if (path === '/favicon.ico') {
      res.writeHead(404)
      res.end()
      return
    }
    hits.push(path)
    handler(path, res, req)
  })
  await new Promise<void>((resolve) => server.listen(0, resolve))
  port = (server.address() as AddressInfo).port
  closeServer = () =>
    new Promise((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
  dir = mkdtempSync(join(tmpdir(), 'webscoop-network-'))
  sm = new StateManager(join(dir, 'state.db'))
})

afterEach(async () => {
  await closeServer()
  sm.close()
  rmSync(dir, { recursive: true, force: true })
})

function html(res: ServerResponse, body: string, headers = {}): void {
  res.writeHead(200, { 'content-type': 'text/html', ...headers })
  res.end(body)
}

function redirect(res: ServerResponse, location: string): void {
  res.writeHead(301, { location })
  res.end()
}

function createProject(config: Partial<CrawlConfig> = {}, incrementalOnly = false): CrawlProject {
  const now = new Date().toISOString()
  const project: CrawlProject = {
    id: 'p1',
    name: 'Network',
    url: `http://127.0.0.1:${port}/`,
    outputDir: join(dir, 'mirror'),
    status: 'idle',
    config: {
      ...defaultCrawlConfig(),
      requestDelay: 0,
      retries: 0,
      retryDelay: 10,
      respectRobotsTxt: false,
      ...config
    },
    stats: defaultStats(),
    schedule: incrementalOnly
      ? { enabled: false, cron: '', incrementalOnly: true }
      : undefined,
    createdAt: now,
    updatedAt: now
  } as CrawlProject
  sm.createProject(project)
  return project
}

function savedFiles(): string[] {
  return (readdirSync(join(dir, 'mirror'), { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(join(dir, 'mirror').length + 1))
    .map((path) => path.replace(/\\/g, '/').replace(/^[^/]+\//, ''))
    .sort()
}

const read = (path: string): string => readFileSync(join(dir, 'mirror', '127.0.0.1', path), 'utf-8')
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(check: () => boolean): Promise<void> {
  while (!check()) await wait(10)
}

describe('dropped connections', () => {
  const svg = gzipSync(Buffer.from(`<svg>${randomBytes(20_000).toString('hex')}</svg>`))
  const svgHeaders = {
    'content-type': 'image/svg+xml',
    'content-encoding': 'gzip',
    'content-length': svg.length
  }
  /** Sends the first bytes of the compressed file, then cuts the connection. */
  function cutOff(res: ServerResponse): void {
    res.writeHead(200, svgHeaders)
    res.write(svg.subarray(0, 100))
    setTimeout(() => res.socket?.destroy(), 30)
  }

  it('fails a compressed file that is cut off and finishes the crawl', async () => {
    handler = (path, res) => (path === '/' ? html(res, '<img src="/a.svg">') : cutOff(res))
    await new Crawler(createProject(), sm).start()
    expect(sm.getUrlStats('p1').failed).toBeGreaterThanOrEqual(1)
    expect(savedFiles()).toEqual(['_webscoop/placeholder.svg', 'index.html'])
  }, 5000)

  it('retries a compressed file that is cut off as often as configured', async () => {
    handler = (path, res) => {
      if (path === '/') return html(res, '<img src="/a.svg">')
      if (hits.filter((hit) => hit === '/a.svg').length < 3) return cutOff(res)
      res.writeHead(200, svgHeaders)
      res.end(svg)
    }
    await new Crawler(createProject({ retries: 2 }), sm).start()
    expect(hits.filter((hit) => hit === '/a.svg')).toHaveLength(3)
    expect(savedFiles()).toEqual(['a.svg', 'index.html'])
  }, 5000)

  it('gives up after the configured number of retries', async () => {
    handler = (path, res) => (path === '/' ? html(res, '<img src="/a.svg">') : cutOff(res))
    await new Crawler(createProject({ retries: 2 }), sm).start()
    expect(hits.filter((hit) => hit === '/a.svg')).toHaveLength(3)
  }, 5000)

  it('retries after a pause when the connection drops while paused', async () => {
    let cut: (() => void) | null = null
    handler = (path, res) => {
      if (path === '/') return html(res, '<a href="/a.html">a</a>')
      if (hits.filter((hit) => hit === '/a.html').length > 1) return html(res, 'complete')
      cut = () => res.socket?.destroy()
    }
    const crawler = new Crawler(createProject({ retries: 1 }), sm)
    const run = crawler.start()
    await waitFor(() => cut !== null)
    crawler.pause()
    cut!()
    await wait(150)
    expect(hits.filter((hit) => hit === '/a.html')).toHaveLength(1)
    crawler.resume()
    await run
    expect(read('a.html')).toContain('complete')
  }, 5000)
})

describe('cancel', () => {
  it('stops a large download that is still running', async () => {
    let closed = false
    handler = (path, res) => {
      if (path === '/') return html(res, '<a href="/big.zip">zip</a>')
      res.writeHead(200, { 'content-type': 'application/zip', 'content-length': 50_000_000 })
      const timer = setInterval(() => res.write(Buffer.alloc(50_000)), 20)
      res.on('close', () => {
        clearInterval(timer)
        closed = true
      })
    }
    const crawler = new Crawler(createProject(), sm)
    const run = crawler.start()
    let received = 0
    crawler.on('event', (event: { type: string; data: { downloaded: number } }) => {
      if (event.type === 'download-progress') received = event.data.downloaded
    })
    await waitFor(() => hits.includes('/big.zip'))
    await wait(200)
    const start = Date.now()
    crawler.cancel()
    await run
    expect(Date.now() - start).toBeLessThan(1000)
    await waitFor(() => closed)
    expect(received).toBeLessThan(50_000_000)
    // Still pending, so the next run downloads it.
    expect(sm.getPendingUrls('p1').map(({ url }) => new URL(url).pathname)).toContain('/big.zip')
  }, 5000)

  it('does not wait for a long delay between requests', async () => {
    handler = (_path, res) => html(res, 'page')
    const crawler = new Crawler(createProject({ requestDelay: 60_000 }), sm)
    const run = crawler.start()
    await wait(100)
    crawler.cancel()
    await run
    expect(hits).toEqual([])
  }, 3000)
})

describe('redirects', () => {
  it('resolves relative links against the redirect target', async () => {
    handler = (path, res) => {
      if (path === '/') return html(res, '<a href="/docs">docs</a>')
      if (path === '/docs') return redirect(res, '/manual/v2/')
      if (path === '/manual/v2/') return html(res, '<a href="intro.html">intro</a>')
      if (path === '/manual/v2/intro.html') return html(res, 'intro')
      res.writeHead(404)
      res.end()
    }
    await new Crawler(createProject(), sm).start()
    expect(savedFiles()).toEqual(['docs/index.html', 'index.html', 'manual/v2/intro.html'])
    expect(read('docs/index.html')).toContain('href="../manual/v2/intro.html"')
  })

  it('does not save a page of another site', async () => {
    handler = (path, res) => {
      if (path === '/') return html(res, '<a href="/out">out</a>')
      if (path === '/out') return redirect(res, `http://localhost:${port}/other`)
      html(res, 'other site')
    }
    await new Crawler(createProject(), sm).start()
    expect(savedFiles()).toEqual(['index.html'])
  })

  it('follows a start page that redirects to another host name of the site', async () => {
    handler = (path, res, req) => {
      if (req.headers.host?.startsWith('127.')) return redirect(res, `http://localhost:${port}${path}`)
      html(res, path === '/' ? '<a href="/a.html">a</a>' : 'page a')
    }
    const project = createProject()
    await new Crawler(project, sm).start()
    expect(savedFiles()).toEqual(['a.html', 'index.html'])
    expect(read('index.html')).toContain('href="./a.html"')

    // The other host name is still known when a crawl is resumed.
    sm.updateUrlStatus('p1', `${project.url}a.html`, 'pending')
    await new Crawler(project, sm).start()
    expect(sm.getUrlStats('p1')).toMatchObject({ pending: 0, skipped: 1 }) // /favicon.ico
  })
})

describe('saved files and limits', () => {
  it('keeps files whose names differ only in upper and lower case', async () => {
    handler = (path, res) =>
      html(res, path === '/' ? '<a href="/About.html">1</a><a href="/about.html">2</a>' : `at ${path}`)
    await new Crawler(createProject({ concurrency: 1 }), sm).start()
    expect(savedFiles()).toHaveLength(3)
    const bodies = savedFiles().map(read).join()
    expect(bodies).toContain('at /About.html')
    expect(bodies).toContain('at /about.html')
  })

  it('stays within the depth limit on every incremental run', async () => {
    handler = (path, res) => html(res, `<a href="/p${Number(path.slice(2) || 0) + 1}">next</a>`)
    const project = createProject({ maxDepth: 2 }, true)
    await new Crawler(project, sm).start()
    const first = savedFiles()
    await new Crawler(project, sm).start()
    await new Crawler(project, sm).start()
    expect(first).toEqual(['index.html', 'p1/index.html', 'p2/index.html'])
    expect(savedFiles()).toEqual(first)
  })

  it('reads the start page for links when it does not match the include patterns', async () => {
    const project = createProject()
    project.config.filters = { ...project.config.filters, includePatterns: ['/blog/'] }
    handler = (path, res) =>
      html(res, path === '/' ? '<a href="/blog/a.html">a</a><a href="/shop.html">s</a>' : 'post')
    await new Crawler(project, sm).start()
    expect(savedFiles()).toEqual(['blog/a.html'])
    expect(hits).toEqual(['/', '/blog/a.html'])
  })
})
