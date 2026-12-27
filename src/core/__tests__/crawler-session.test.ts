import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Crawler } from '../crawler'
import { Downloader, getAuthCookies } from '../downloader'
import { JsRenderer } from '../renderer'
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
  dir = mkdtempSync(join(tmpdir(), 'webscoop-session-'))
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

const auth = (values: object): Partial<CrawlConfig> => ({ auth: values as CrawlConfig['auth'] })

function createProject(config: Partial<CrawlConfig> = {}, incrementalOnly = false): CrawlProject {
  const now = new Date().toISOString()
  const project: CrawlProject = {
    id: 'p1',
    name: 'Session',
    url: `http://127.0.0.1:${port}/`,
    outputDir: join(dir, 'mirror'),
    status: 'idle',
    config: {
      ...defaultCrawlConfig(),
      requestDelay: 0,
      retries: 0,
      respectRobotsTxt: false,
      ...config
    },
    stats: defaultStats(),
    schedule: incrementalOnly ? { enabled: false, cron: '', incrementalOnly: true } : undefined,
    createdAt: now,
    updatedAt: now
  }
  sm.createProject(project)
  return project
}

const crawl = (project: CrawlProject): Promise<void> => new Crawler(project, sm).start()
const saved = (outputDir: string): string[] => readdirSync(join(outputDir, '127.0.0.1')).sort()

describe('cookies', () => {
  let cookies: Record<string, string | undefined>
  beforeEach(() => {
    cookies = {}
  })

  it.each([
    ['sid=1; theme=dark; token=9', 'sid=1; theme=dark; token=9'],
    ['sid=1; Path=/; HttpOnly\ntheme=dark; Path=/', 'sid=1; theme=dark'],
    ['Set-Cookie: sid=1; Path=/; HttpOnly', 'sid=1']
  ])('sends every pasted cookie: %j', async (pasted, sent) => {
    handler = (path, res, req) => {
      cookies[path] = req.headers.cookie
      html(res, 'x')
    }
    await crawl(createProject(auth({ type: 'cookie', cookies: pasted })))
    expect(cookies['/']).toBe(sent)
  })

  it.each(['https://shop.test/', 'http://shop.test/'])('keeps __Secure- and __Host- cookies of %s', (url) => {
    const downloader = new Downloader(defaultCrawlConfig())
    downloader.setCookies(url, 'a=1; __Secure-sid=2; __Host-id=3')
    const sent = (address: string): string => downloader['cookieJar'].getCookieStringSync(address)
    expect(sent('https://shop.test/cart/list')).toBe('a=1; __Secure-sid=2; __Host-id=3')
    expect(sent('http://shop.test/')).toBe('a=1')
  })

  it('keeps a cookie that the site sets on its own', async () => {
    handler = (path, res, req) => {
      cookies[path] = req.headers.cookie
      html(res, '<a href="/b.html">b</a>', path === '/' ? { 'set-cookie': 'sess=abc; Path=/' } : {})
    }
    await crawl(createProject())
    expect(cookies['/b.html']).toBe('sess=abc')
  })
})

describe('changed projects', () => {
  const twoPages = (path: string, res: ServerResponse): void =>
    html(res, path === '/' ? '<a href="/a.html">a</a>' : 'x')

  it('starts over when the address was changed', async () => {
    handler = (_path, res) => html(res, 'x')
    const project = createProject()
    sm.addUrl('p1', project.url, null, 0)
    sm.addUrl('p1', `${project.url}old.html`, null, 1)
    await crawl({ ...project, url: `${project.url}new/` })
    expect(hits).toEqual(['/new/'])
  })

  it('downloads saved files again when a resumed project has a new folder', async () => {
    handler = twoPages
    const project = createProject()
    await crawl(project)
    sm.addUrl('p1', `${project.url}rest.html`, null, 1)
    const outputDir = join(dir, 'other')
    await crawl({ ...project, outputDir })
    expect(saved(outputDir)).toEqual(['a.html', 'index.html', 'rest.html'])
  })

  it('does not download existing files again on resume', async () => {
    handler = twoPages
    const project = createProject()
    await crawl(project)
    sm.addUrl('p1', `${project.url}rest.html`, null, 1)
    hits = []
    await crawl(project)
    expect(hits).toEqual(['/rest.html'])
  })

  it('restores a deleted file in an update run', async () => {
    handler = (path, res, req) => {
      if (req.headers['if-none-match']) {
        res.writeHead(304)
        res.end()
        return
      }
      html(res, path === '/' ? '<a href="/a.html">a</a>' : 'x', { etag: '"1"' })
    }
    const project = createProject({}, true)
    await crawl(project)
    rmSync(join(project.outputDir, '127.0.0.1', 'a.html'))
    await crawl(project)
    expect(saved(project.outputDir)).toEqual(['a.html', 'index.html'])
  })
})

const chromium = await JsRenderer.findChromiumPath()

describe.skipIf(!chromium)('login in rendered pages', () => {
  it('sends basic auth to the own host only and cookies to no other site', async () => {
    const seen: Record<string, { authorization?: string; cookie?: string }> = {}
    handler = (path, res, req) => {
      const { authorization, cookie } = req.headers
      seen[(req.headers.host ?? '').split(':')[0] + path] = { authorization, cookie }
      if (path === '/leave') {
        res.writeHead(302, { location: `http://localhost:${port}/landed` })
        res.end()
        return
      }
      html(res, 'page')
    }
    const renderer = new JsRenderer()
    const own = `http://127.0.0.1:${port}/`
    await renderer.launch(
      {
        ...defaultCrawlConfig(),
        ...auth({ type: 'basic', username: 'u', password: 'p', cookies: 'sid=1' })
      },
      own
    )
    try {
      await Promise.all([
        renderer.render(own, 0),
        renderer.render(`${own}leave`, 0),
        renderer.render(`http://localhost:${port}/`, 0, false)
      ])
    } finally {
      await renderer.close()
    }
    expect(seen['127.0.0.1/']).toEqual({ authorization: 'Basic dTpw', cookie: 'sid=1' })
    expect(seen['localhost/']).toEqual({})
    expect(seen['localhost/landed']).toEqual({})
  }, 40_000)
})

it('accepts cookies copied together with the header name', () => {
  const login = (cookies: string): string => getAuthCookies({ auth: { type: 'cookie', cookies } })
  expect(login('Cookie: sid=1; theme=dark')).toBe('sid=1; theme=dark')
  expect(login('cookie:\nsid=1')).toBe('sid=1')
  expect(login('Set-Cookie: sid=1; Path=/')).toBe('Set-Cookie: sid=1; Path=/')
  expect(login('cookie_consent=yes; cookie=2')).toBe('cookie_consent=yes; cookie=2')
})
