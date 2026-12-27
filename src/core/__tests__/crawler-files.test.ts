import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Crawler } from '../crawler'
import { Downloader } from '../downloader'
import { resolveMirrorSite } from '../mirror-server'
import { freeOutputDir } from '../output-dir'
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
  dir = mkdtempSync(join(tmpdir(), 'webscoop-files-'))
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

function createProject(config: Partial<CrawlConfig> = {}, incrementalOnly = false): CrawlProject {
  const now = new Date().toISOString()
  const project: CrawlProject = {
    id: 'p1',
    name: 'Files',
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
const root = (): string => join(dir, 'mirror', '127.0.0.1')
const read = (path: string): string => readFileSync(join(root(), path), 'utf-8')
const savedFiles = (): string[] =>
  readdirSync(root(), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(root().length + 1).replace(/\\/g, '/'))
    .sort()

function send(res: ServerResponse, type: string, body: string | Buffer, status = 200): void {
  res.writeHead(status, { 'content-type': type })
  res.end(body)
}

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
)

const chromium = await JsRenderer.findChromiumPath()

describe.skipIf(!chromium)('JS rendering', () => {
  it('saves linked files as they are and reports server errors', async () => {
    handler = (path, res) => {
      if (path === '/') html(res, '<a href="/photo.png">p</a><a href="/data.json">j</a><a href="/f.zip">z</a><a href="/err">e</a>')
      else if (path === '/photo.png') send(res, 'image/png', PNG)
      else if (path === '/data.json') send(res, 'application/json', '{"a":1}')
      else if (path === '/f.zip') send(res, 'application/zip', 'ZIP')
      else send(res, 'text/html', 'BROKEN', 500)
    }
    await crawl(createProject({ enableJsRendering: true, jsRenderWaitTime: 0 }))
    expect(savedFiles()).toEqual(['data.json', 'f.zip', 'index.html', 'photo.png'])
    expect(readFileSync(join(root(), 'photo.png')).equals(PNG)).toBe(true)
    expect(read('data.json')).toBe('{"a":1}')
    expect(read('f.zip')).toBe('ZIP')
    expect(sm.getUrlStats('p1').failed).toBe(1) // /err
  }, 60_000)

  it('keeps AJAX data of an excluded type in the page only', async () => {
    handler = (path, res) => {
      if (path === '/') html(res, "<script>fetch('/api/items')</script>")
      else send(res, 'application/json', '{"n":4711}')
    }
    const filters = { ...defaultCrawlConfig().filters, excludeExtensions: ['.json'] }
    await crawl(createProject({ enableJsRendering: true, captureAjax: true, jsRenderWaitTime: 300, filters }))
    expect(savedFiles()).toEqual(['index.html'])
    expect(read('index.html')).toContain('4711')
  }, 60_000)
})

describe('links to the same page in another form', () => {
  it('links /index.html and reordered queries to the saved file', async () => {
    handler = (path, res) =>
      html(
        res,
        path === '/'
          ? '<a href="/b.html">b</a><a href="/list?x=1&y=2">q</a>'
          : '<a id="home" href="/index.html">home</a><a id="list" href="/list?y=2&x=1">q</a>'
      )
    await crawl(createProject())
    const page = read('b.html')
    expect(page).toContain('id="home" href="./index.html"')
    expect(page).toMatch(/id="list" href="\.\/list_\w+\/index\.html"/)
  })
})

describe('pages with a dot in the last part of the address', () => {
  const pages = (path: string, res: ServerResponse): void =>
    html(res, path === '/' ? '<a href="/docs/2.1">v</a><a href="/docs/2.1/intro">i</a>' : 'x')

  it('saves them as a folder next to their sub-pages', async () => {
    handler = pages
    const project = createProject({ concurrency: 1 })
    await crawl(project)
    expect(savedFiles()).toEqual(['docs/2.1/index.html', 'docs/2.1/intro/index.html', 'index.html'])
    expect(read('index.html')).toContain('href="./docs/2.1/index.html"')
    expect(await resolveMirrorSite(project.outputDir, `${project.url}docs/2.1`)).toMatchObject({
      entryPath: '/docs/2.1/',
      entryFile: join(root(), 'docs', '2.1', 'index.html')
    })
  })

  it('replaces the file that an older version saved', async () => {
    handler = pages
    const project = createProject({ concurrency: 1 }, true)
    mkdirSync(join(root(), 'docs'), { recursive: true })
    writeFileSync(join(root(), 'docs', '2.1'), 'old')
    for (const [url, path] of [[project.url, null], [`${project.url}docs/2.1`, '127.0.0.1/docs/2.1']] as const) {
      sm.addUrl('p1', url, null, 0)
      sm.updateUrlStatus('p1', url, 'completed', path ?? undefined, 'text/html')
    }
    await crawl(project)
    expect(savedFiles()).toEqual(['docs/2.1/index.html', 'docs/2.1/intro/index.html', 'index.html'])
  })
})

describe('page contents', () => {
  it('drops CORS attributes of saved files only', async () => {
    handler = (path, res) =>
      path === '/a.js'
        ? send(res, 'text/javascript', '1')
        : html(res, '<script src="/a.js" crossorigin="anonymous" integrity="sha384-x" defer></script><script src="https://cdn.test/b.js" crossorigin></script>')
    await crawl(createProject())
    expect(read('index.html')).toMatch(/<script src="\.\/a\.js" defer(="")?>/)
    expect(read('index.html')).toMatch(/<script src="https:\/\/cdn\.test\/b\.js" crossorigin/)
  })

  it('saves lazy images and follows refresh tags', async () => {
    handler = (path, res) =>
      path.endsWith('.png')
        ? send(res, 'image/png', PNG)
        : html(res, path === '/' ? '<img data-src="/l.png" data-srcset="/s.png 2x"><meta http-equiv="refresh" content="0; url=/next.html">' : 'x')
    await crawl(createProject())
    expect(savedFiles()).toEqual(['index.html', 'l.png', 'next.html', 's.png'])
    expect(read('index.html')).toContain('data-src="./l.png" data-srcset="./s.png 2x"')
    expect(read('index.html')).toContain('content="0; url=./next.html"')
  })
})

it('keeps the speed limit for large files', async () => {
  const size = 9 * 1024 * 1024
  handler = (_path, res) => {
    res.writeHead(200, { 'content-type': 'application/zip', 'content-length': size })
    res.end(Buffer.alloc(size, 1))
  }
  const downloader = new Downloader({ ...defaultCrawlConfig(), requestDelay: 0, downloadSpeedLimit: 6 * 1024 })
  const start = Date.now()
  const result = await downloader.download(`http://127.0.0.1:${port}/big.zip`)
  expect(result).toMatchObject({ success: true, size })
  expect(Date.now() - start).toBeGreaterThan(1000)
  expect(Date.now() - start).toBeLessThan(4000)
  downloader.cancel()
}, 10_000)

it('deletes the logs together with the project', () => {
  createProject()
  sm.addLog('p1', { level: 'info', message: 'x', timestamp: 1 })
  sm.deleteProject('p1')
  expect(sm.getLogs('p1', 10)).toEqual([])
})

it('finds a folder that no other project uses', () => {
  const used = [{ outputDir: 'C:\\Dl\\site' }, { outputDir: 'C:/dl/site_2/' }]
  expect(freeOutputDir('C:\\Dl\\Site', used)).toBe('C:\\Dl\\Site_3')
  expect(freeOutputDir('C:\\Dl\\other', used)).toBe('C:\\Dl\\other')
  expect(freeOutputDir('', used)).toBe('')
})

it('downloads files whose CSS address has escaped characters', async () => {
  handler = (path, res) => {
    if (path === '/') html(res, '<style>a{background:url(/y\\ 8.png)}</style><link rel="stylesheet" href="/m.css">')
    else if (path === '/m.css') res.writeHead(200, { 'content-type': 'text/css' }).end('a{background:url(/a\\(1\\).png)}')
    else res.writeHead(200, { 'content-type': 'image/png' }).end('x')
  }
  await new Crawler(createProject(), sm).start()
  expect(hits).toEqual(expect.arrayContaining(['/y%208.png', '/a(1).png']))
  expect(readFileSync(join(dir, 'mirror/127.0.0.1/m.css'), 'utf-8')).toContain('url(./a%281%29.png)')
})
