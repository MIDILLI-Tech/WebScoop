import { createServer, type IncomingMessage, type RequestListener, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Crawler } from '../crawler'
import { StateManager } from '../state-manager'
import { defaultCrawlConfig, defaultStats, type CrawlConfig, type CrawlProject } from '../types'

let dir: string
let sm: StateManager
let server: Server | undefined
let logs: string[]

beforeEach(() => {
  logs = []
  dir = mkdtempSync(join(tmpdir(), 'webscoop-http-'))
  sm = new StateManager(join(dir, 'state.db'))
})

afterEach(async () => {
  server?.closeAllConnections()
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
  server = undefined
  sm.close()
  rmSync(dir, { recursive: true, force: true })
})

/** Address of a server that speaks only http. */
async function listen(handler: RequestListener): Promise<string> {
  server = createServer(handler)
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  return `127.0.0.1:${(server.address() as AddressInfo).port}`
}

async function crawl(url: string, config: Partial<CrawlConfig> = {}): Promise<CrawlProject> {
  const now = new Date().toISOString()
  const project: CrawlProject = {
    id: 'p1',
    name: 'Http',
    url,
    outputDir: join(dir, 'mirror'),
    status: 'idle',
    config: { ...defaultCrawlConfig(), retries: 0, requestDelay: 0, timeout: 3000, ...config },
    stats: defaultStats(),
    createdAt: now,
    updatedAt: now
  } as CrawlProject
  sm.createProject(project)
  const crawler = new Crawler(project, sm)
  crawler.on('log', (entry: { message: string }) => logs.push(entry.message))
  await crawler.start()
  return sm.getProject('p1')!
}

it('offers http when the site does not answer over https', async () => {
  const requests: IncomingMessage[] = []
  const host = await listen((req, res) => {
    requests.push(req)
    res.end('page')
  })
  const auth = { type: 'basic', username: 'me', password: 'secret', cookies: 'sid=1' } as CrawlConfig['auth']
  const project = await crawl(`https://${host}/docs`, { auth })
  expect(project.status).toBe('error')
  expect(project.stats.httpFallback).toEqual({ from: `https://${host}/docs`, to: `http://${host}/docs` })
  // One look only, without the login data
  expect(requests.map((req) => req.url)).toEqual(['/docs'])
  expect(requests[0].headers.authorization).toBeUndefined()
  expect(requests[0].headers.cookie).toBeUndefined()
  expect(logs.some((message) => message.includes(`it answers at http://${host}/docs`))).toBe(true)
})

it('offers nothing when http does not help', async () => {
  const host = await listen((req, res) => {
    res.writeHead(301, { location: `https://${req.headers.host}/` }).end()
  })
  expect((await crawl(`https://${host}/`)).stats.httpFallback).toBeUndefined()
})

it('offers nothing when no server answers or the site already uses http', async () => {
  expect((await crawl('https://127.0.0.1:1/')).stats.httpFallback).toBeUndefined()
  sm.deleteProject('p1')
  const host = await listen((_req, res) => {
    res.writeHead(500).end()
  })
  const project = await crawl(`http://${host}/`)
  expect(project.status).toBe('error')
  expect(project.stats.httpFallback).toBeUndefined()
})
