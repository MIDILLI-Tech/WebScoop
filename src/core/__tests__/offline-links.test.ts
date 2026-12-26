import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Crawler } from '../crawler'
import { startMirrorServer } from '../mirror-server'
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
  dir = mkdtempSync(join(tmpdir(), 'webscoop-links-'))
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

/** Serves the given pages; images, styles and unknown pages get a stand-in. */
function site(pages: Record<string, string>): void {
  handler = (path, res) => {
    if (path in pages) return html(res, pages[path])
    const type = /\.(png|jpg)/.test(path)
      ? 'image/png'
      : /\.css/.test(path)
        ? 'text/css'
        : /\.svg/.test(path)
          ? 'image/svg+xml'
          : 'text/html'
    res.writeHead(200, { 'content-type': type })
    res.end(type === 'text/html' ? `page ${path}` : '')
  }
}

const crawl = (project: CrawlProject): Promise<void> => new Crawler(project, sm).start()

/** The file a link in a saved page leads to, read the way a browser does. */
function follow(page: string, link: string, base = page): string {
  const root = 'http://mirror/'
  const url = new URL(link.replace(/&amp;/g, '&').replace(/&#39;/g, "'"), new URL(base, root + page))
  return decodeURIComponent(url.pathname.slice(1)) + url.hash
}

describe('links in saved pages', () => {
  it('links addresses with & and apostrophes', async () => {
    site({ '/': `<a id="q" href="/list?a=1&amp;b=2">x</a><a id="r" href="/rubik's.html">y</a>` })
    await crawl(createProject())
    const page = read('index.html')
    const link = (id: string): string => new RegExp(`id="${id}" href="([^"]*)"`).exec(page)![1]
    expect(savedFiles()).toContain(follow('index.html', link('q')))
    expect(savedFiles()).toContain(follow('index.html', link('r')))
  })

  it('links quoted url() values in style attributes', async () => {
    site({ '/': '<div style="background:url(&quot;/img/bg.png&quot;)">x</div>' })
    await crawl(createProject())
    expect(read('index.html')).toContain('url(&quot;./img/bg.png&quot;)')
  })

  it('keeps the section of a link', async () => {
    site({ '/': '<a href="/guide.html#setup">x</a><svg><use href="/icons.svg#home"></use></svg>' })
    await crawl(createProject())
    expect(read('index.html')).toContain('href="./guide.html#setup"')
    expect(read('index.html')).toContain('href="./icons.svg#home"')
  })

  it('escapes characters in file names that have a meaning in links', async () => {
    site({ '/': '<img src="/my%20pic%231.png"><div style="background:url(/a%20%28b%29.png)">x</div>' })
    await crawl(createProject())
    expect(savedFiles()).toContain('my pic#1.png')
    expect(savedFiles()).toContain('a (b).png')
    expect(read('index.html')).toContain('src="./my%20pic%231.png"')
    expect(read('index.html')).toContain('url(./a%20%28b%29.png)')
  })

  it('finds image maps, frames, image buttons, backgrounds, sprites and imported styles', async () => {
    site({
      '/': `<style>@import "/imp.css";</style><table background="/tb.png"></table>
        <map><area href="/area.html"></map><input type="image" src="/btn.png">
        <svg><use xlink:href="/icons.svg#a"></use></svg><video><track src="/sub.html"></video>`
    })
    await crawl(createProject())
    expect(savedFiles()).toEqual(
      ['area.html', 'btn.png', 'icons.svg', 'imp.css', 'index.html', 'sub.html', 'tb.png']
    )
    const page = read('index.html')
    for (const link of ['@import "./imp.css"', '"./tb.png"', '"./area.html"', '"./btn.png"', '"./sub.html"']) {
      expect(page).toContain(link)
    }
  })

  it('finds the pages of a frameset', async () => {
    site({ '/': '<html><head></head><frameset><frame src="/menu.html"></frameset></html>' })
    await crawl(createProject())
    expect(savedFiles()).toEqual(['index.html', 'menu.html'])
    expect(read('index.html')).toContain('src="./menu.html"')
  })
})

describe('pages with <base href>', () => {
  const pages = {
    '/': '<a href="/docs/a/">a</a>',
    '/docs/a/':
      '<html><head><base href="/"><link rel="stylesheet" href="css/s.css"></head><body><a href="b.html">b</a></body></html>'
  }
  const cssLink = (page: string): string => /stylesheet" href="([^"]*)"/.exec(page)![1]
  const baseLink = (page: string): string => /<base href="([^"]*)"/.exec(page)![1]

  it('links relative to the base, also after an update run', async () => {
    site(pages)
    const project = createProject({}, true)
    await crawl(project)
    const first = read('docs/a/index.html')
    expect(follow('docs/a/index.html', cssLink(first), baseLink(first))).toBe('css/s.css')
    expect(first).toContain('href="./b.html"')

    // The server confirms every page as unchanged, so the saved copy is reused.
    handler = (_path, res) => {
      res.writeHead(304)
      res.end()
    }
    await crawl(project)
    expect(read('docs/a/index.html')).toBe(first)
  })

  it('points to the folder when its start page is not saved', async () => {
    site({ ...pages, '/docs/a/': pages['/docs/a/'].replace('base href="/"', 'base href="/assets/"') })
    await crawl(createProject())
    const page = read('docs/a/index.html')
    expect(baseLink(page)).toBe('../../assets/')
    expect(follow('docs/a/index.html', cssLink(page), baseLink(page))).toBe('assets/css/s.css')
  })

  it('works on the local server', async () => {
    site(pages)
    await crawl(createProject())
    const rootDir = join(dir, 'mirror', '127.0.0.1')
    const server = await startMirrorServer({
      rootDir,
      entryPath: '/',
      entryFile: join(rootDir, 'index.html')
    })
    try {
      const page = await (await fetch(new URL('/docs/a/', server.url))).text()
      expect(cssLink(page)).toBe('/css/s.css')
      expect(baseLink(page)).toBe('/index.html')
    } finally {
      await server.close()
    }
  })
})

it('counts the waiting files of a resumed crawl from the start', async () => {
  site({})
  const project = createProject()
  sm.addUrl('p1', project.url, null, 0)
  for (let i = 0; i < 9; i++) sm.addUrl('p1', `${project.url}n${i}.html`, null, 1)
  const crawler = new Crawler(project, sm)
  const totals: number[] = []
  crawler.on('crawl-event', (event) => {
    if (event.type === 'stats-update') totals.push(event.data.totalUrls)
  })
  await crawler.start()
  expect(totals[0]).toBe(10)
  expect(crawler.getStats().downloadedUrls).toBe(10)
})
