import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Crawler } from '../crawler'
import { StateManager } from '../state-manager'
import { defaultCrawlConfig, defaultStats, type CrawlConfig } from '../types'

let dir: string
let sm: StateManager
let baseUrl: string
let closeServer: () => Promise<void>

beforeEach(async () => {
  // Every page /p<n> links to more pages with <a> and, like VitePress locale
  // or canonical links, with <link> elements whose type is unknown.
  const server = createServer((req, res) => {
    const path = req.url || '/'
    if (path === '/image') {
      res.writeHead(200, { 'content-type': 'image/png' })
      res.end('png')
      return
    }
    const n = path === '/' ? 0 : Number(/^\/p(\d+)$/.exec(path)?.[1] ?? NaN)
    if (Number.isNaN(n)) {
      res.writeHead(404)
      res.end()
      return
    }
    const links = [1, 2, 3].map((i) => `<link rel="alternate" href="/p${n * 3 + i}">`).join('')
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end(`<html><head>${links}<link rel="other" href="/image"></head><body><a href="/p${n * 3 + 1}00">x</a></body></html>`)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
  closeServer = () =>
    new Promise((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
  dir = mkdtempSync(join(tmpdir(), 'webscoop-limits-'))
  sm = new StateManager(join(dir, 'state.db'))
})

afterEach(async () => {
  sm.close()
  await closeServer()
  rmSync(dir, { recursive: true, force: true })
})

async function crawl(config: Partial<CrawlConfig>): Promise<string[]> {
  const now = new Date().toISOString()
  const project = {
    id: 'p1',
    name: 'Limits',
    url: baseUrl,
    outputDir: join(dir, 'mirror'),
    status: 'idle' as const,
    config: { ...defaultCrawlConfig(), requestDelay: 0, retries: 0, respectRobotsTxt: false, ...config },
    stats: defaultStats(),
    createdAt: now,
    updatedAt: now
  }
  sm.createProject(project)
  await new Crawler(project, sm).start()
  return sm.getCompletedUrls('p1').map((url) => new URL(url).pathname).sort()
}

describe('page and depth limits for links of unknown type', () => {
  it('saves exactly maxPages pages with parallel downloads and keeps assets', async () => {
    const saved = await crawl({ maxPages: 5, maxDepth: 0, concurrency: 6 })
    expect(saved.filter((path) => path !== '/image')).toHaveLength(5)
    expect(saved).toContain('/image')
  })

  it('counts them as one level deeper', async () => {
    const saved = await crawl({ maxPages: 0, maxDepth: 1, concurrency: 3 })
    expect(saved).toEqual(['/', '/image', '/p1', '/p100', '/p2', '/p3'])
  })
})
