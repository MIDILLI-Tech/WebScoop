import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Crawler } from '../crawler'
import { StateManager } from '../state-manager'
import { defaultCrawlConfig, defaultStats, type CrawlProject, type CrawlStats } from '../types'

const page = (body: string): string =>
  `<html><head><link rel="stylesheet" href="/style.css"></head><body>${body}</body></html>`

let dir: string
let sm: StateManager
let project: CrawlProject
let pages: Record<string, string>
/** Called for each request; return true to leave the request unanswered. */
let intercept: (path: string) => boolean
let hits: string[]
let closeServer: () => Promise<void>

beforeEach(async () => {
  pages = {
    '/': page('<a href="/docs/">docs</a><a href="/slow">slow</a>'),
    '/docs/': page('<a href="setup">setup</a><a href="/">home</a>'),
    '/docs/setup': page('<a href="./">docs</a><a href="/slow">slow</a>'),
    '/slow': page('<a href="/docs/setup">setup</a>'),
    '/style.css': 'body { color: red }',
    '/favicon.ico': 'icon'
  }
  intercept = () => false
  hits = []
  const server = createServer((req, res) => {
    const path = req.url || '/'
    hits.push(path)
    if (intercept(path)) return
    const body = pages[path]
    if (body === undefined) {
      res.writeHead(404)
      res.end()
      return
    }
    const etag = `"${Buffer.from(body).toString('base64url')}"`
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { etag })
      res.end()
      return
    }
    const type = path.endsWith('.css') ? 'text/css' : path.endsWith('.ico') ? 'image/x-icon' : 'text/html'
    res.writeHead(200, { 'content-type': type, etag })
    res.end(body)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  closeServer = () =>
    new Promise((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })

  dir = mkdtempSync(join(tmpdir(), 'webscoop-resume-'))
  sm = new StateManager(join(dir, 'state.db'))
  const now = new Date().toISOString()
  project = {
    id: 'p1',
    name: 'Resume',
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    outputDir: join(dir, 'mirror'),
    status: 'idle',
    config: {
      ...defaultCrawlConfig(),
      maxDepth: 5,
      concurrency: 1,
      requestDelay: 0,
      retries: 0,
      respectRobotsTxt: false
    },
    stats: defaultStats(),
    createdAt: now,
    updatedAt: now
  }
  sm.createProject(project)
})

afterEach(async () => {
  sm.close()
  await closeServer()
  rmSync(dir, { recursive: true, force: true })
})

function links(file: string): string[] {
  const html = readFileSync(join(project.outputDir, '127.0.0.1', file), 'utf-8')
  return [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1])
}

function expectAllLinksLocal(): void {
  expect(links('index.html')).toEqual(['./style.css', './docs/index.html', './slow/index.html'])
  expect(links('docs/index.html')).toEqual(['../style.css', './setup/index.html', '../index.html'])
  expect(links('docs/setup/index.html')).toEqual([
    '../../style.css',
    '../index.html',
    '../../slow/index.html'
  ])
  expect(links('slow/index.html')).toEqual(['../style.css', '../docs/setup/index.html'])
}

const incremental = (): CrawlProject => ({
  ...project,
  schedule: { enabled: false, cron: '', incrementalOnly: true }
})

describe('links across crawl runs', () => {
  it('rewrites pages saved before a cancel when the crawl is resumed', async () => {
    const first = new Crawler(project, sm)
    intercept = (path) => {
      if (path !== '/slow') return false
      first.cancel()
      return true
    }
    await first.start()
    expect(links('index.html')).toContain('/docs/')
    // The aborted request is resumed, not reported as a failure.
    expect(first.getStats().failedUrls).toBe(0)
    expect(sm.getPendingUrls('p1').map((u) => new URL(u.url).pathname)).toContain('/slow')

    intercept = () => false
    hits = []
    await new Crawler(project, sm).start()
    expect(hits).not.toContain('/')
    expectAllLinksLocal()
  })

  it('links changed pages to unchanged files after an incremental crawl', async () => {
    await new Crawler(project, sm).start()
    expectAllLinksLocal()

    pages['/'] = pages['/'].replace('docs</a>', 'new docs</a>')
    const second = new Crawler(incremental(), sm)
    await second.start()
    expect(second.getStats().filesDownloaded).toBe(1)
    expectAllLinksLocal()
  })

  it('counts the files kept from earlier runs', async () => {
    const files = (stats: CrawlStats): number[] => {
      const kept = Object.values(stats.kept ?? {})
      return [
        stats.filesDownloaded + kept.reduce((sum, { count }) => sum + count, 0),
        stats.totalBytes + kept.reduce((sum, { bytes }) => sum + bytes, 0)
      ]
    }
    const first = new Crawler(project, sm)
    intercept = (path) => {
      if (path !== '/slow') return false
      first.cancel()
      return true
    }
    await first.start()
    intercept = () => false
    const resumed = new Crawler(project, sm)
    await resumed.start()
    const all = files(resumed.getStats())
    expect(all[0]).toBe(6)

    const unchanged = new Crawler(incremental(), sm)
    await unchanged.start()
    expect(unchanged.getStats().filesDownloaded).toBe(0)
    expect(files(unchanged.getStats())).toEqual(all)

    // A changed file is counted once, with its new size
    pages['/slow'] += '<p>new</p>'
    const changed = new Crawler(incremental(), sm)
    await changed.start()
    expect(files(changed.getStats())).toEqual([all[0], all[1] + '<p>new</p>'.length])
  })

  it('keeps local links intact and links unchanged pages to newly saved files', async () => {
    const slow = pages['/slow']
    delete pages['/slow']
    await new Crawler(project, sm).start()
    expect(links('docs/setup/index.html')).toContain('/slow')

    pages['/slow'] = slow
    expect(sm.resetFailedUrls('p1')).toBe(1)
    await new Crawler(project, sm).start()
    expectAllLinksLocal()

    // Further runs without changes must not alter any link.
    await new Crawler(incremental(), sm).start()
    await new Crawler(incremental(), sm).start()
    expectAllLinksLocal()
  })
})
