import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Crawler } from '../crawler'
import { Downloader } from '../downloader'
import { FilterEngine } from '../filters'
import { toRootRelativeLinks } from '../mirror-server'
import { parseCss } from '../parser/css-parser'
import { splitSrcset } from '../parser/srcset-parser'
import { JsRenderer, preferGetResponses } from '../renderer'
import { StateManager } from '../state-manager'
import { rewriteCss, rewriteHtml } from '../url-rewriter'
import { defaultCrawlConfig, defaultStats, type CrawlConfig, type CrawlProject } from '../types'

let dir: string
let sm: StateManager
let servers: Server[]

beforeEach(() => {
  servers = []
  dir = mkdtempSync(join(tmpdir(), 'webscoop-rules-'))
  sm = new StateManager(join(dir, 'state.db'))
})
afterEach(() => {
  for (const server of servers) {
    server.closeAllConnections()
    server.close()
  }
  sm.close()
  rmSync(dir, { recursive: true, force: true })
})

async function serve(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<number> {
  const server = createServer(handler)
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, resolve))
  return (server.address() as AddressInfo).port
}

const html = (res: ServerResponse, body: string, headers = {}): void =>
  void res.writeHead(200, { 'content-type': 'text/html', ...headers }).end(body)
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function createProject(url: string, config: Partial<CrawlConfig> = {}): CrawlProject {
  const project: CrawlProject = {
    id: 'p1', name: 'Rules', url, outputDir: join(dir, 'mirror'), status: 'idle',
    config: {
      ...defaultCrawlConfig(), requestDelay: 0, retries: 0, retryDelay: 1, respectRobotsTxt: false, ...config
    },
    stats: defaultStats(), createdAt: '', updatedAt: ''
  }
  sm.createProject(project)
  return project
}

const local = (url: string): string => `h.test${new URL(url).pathname.replace(/\/$/, '/index.html')}`

describe('robots.txt', () => {
  it('keeps the crawl-delay between parallel requests', async () => {
    const times: number[] = []
    const port = await serve((req, res) => {
      if (req.url === '/robots.txt') return void res.end('User-agent: *\nCrawl-delay: 0.3')
      times.push(Date.now())
      html(res, req.url === '/' ? '<a href="/1.html">1</a><a href="/2.html">2</a><a href="/3.html">3</a>' : '')
    })
    await new Crawler(createProject(`http://127.0.0.1:${port}/`, { respectRobotsTxt: true }), sm).start()
    expect(times.length).toBeGreaterThanOrEqual(4)
    for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1]).toBeGreaterThan(200)
  })

  it('is read for every site that is downloaded', async () => {
    const hits: string[] = []
    const other = await serve((req, res) => {
      hits.push(req.url!)
      if (req.url === '/robots.txt') return void res.end('User-agent: *\nDisallow: /private')
      html(res, '')
    })
    const port = await serve((req, res) => html(res, req.url === '/'
      ? `<a href="http://127.0.0.1:${other}/private.html">x</a><a href="http://127.0.0.1:${other}/open.html">x</a>` : ''))
    await new Crawler(createProject(`http://127.0.0.1:${port}/`, { respectRobotsTxt: true }), sm).start()
    expect(hits).toContain('/open.html')
    expect(hits).not.toContain('/private.html')
    expect(hits.filter((hit) => hit === '/robots.txt')).toHaveLength(1)
  })
})

it('counts pages of other sites from before an interruption', async () => {
  const external: string[] = []
  const other = await serve((req, res) => {
    if (req.url!.endsWith('.html')) external.push(req.url!)
    html(res, '')
  })
  const links = (from: number): string =>
    [0, 1, 2].map((i) => `<a href="http://localhost:${other}/${from + i}.html">x</a>`).join('')
  let slow = true
  const port = await serve((req, res) => {
    if (req.url === '/') return html(res, `<a href="/b.html">b</a>${links(0)}`)
    if (!slow) return html(res, links(10))
  })
  const config = { domainRestriction: 'any' as const, maxExternalPages: 2, maxExternalDepth: 0 }
  const project = createProject(`http://127.0.0.1:${port}/`, config)
  const first = new Crawler(project, sm)
  const run = first.start()
  while (external.length < 2) await wait(10)
  first.cancel()
  await run
  slow = false
  await new Crawler(project, sm).start()
  expect([...new Set(external)].sort()).toEqual(['/0.html', '/1.html'])
})

it('leaves pauses out of the duration', async () => {
  const port = await serve((req, res) =>
    void (req.url === '/' ? html(res, '<a href="/b.html">b</a>') : setTimeout(() => html(res, ''), 150)))
  const crawler = new Crawler(createProject(`http://127.0.0.1:${port}/`), sm)
  const run = crawler.start()
  await wait(100)
  crawler.pause()
  await wait(1500)
  crawler.resume()
  await run
  expect(crawler.getStats().duration).toBeLessThan(1400)
})

describe('login', () => {
  it('goes along to www. of the same site, but not to others', async () => {
    const seen: string[] = []
    const site = await serve((req, res) => {
      const { host, cookie, authorization } = req.headers
      if (req.url === '/favicon.ico') return void res.writeHead(404).end()
      seen.push(`${host}${req.url} ${cookie ?? '-'} ${authorization ? 'auth' : '-'}`)
      if (req.url === '/away') return html(res, '')
      const target = host === 'shop.test' ? 'http://www.shop.test/' : 'http://evil.test/away'
      res.writeHead(302, { location: target }).end()
    })
    const proxy = await serve((req, res) => {
      const { pathname } = new URL(req.url!)
      request({ port: site, path: pathname, headers: req.headers }, (answer) => {
        res.writeHead(answer.statusCode!, answer.headers)
        answer.pipe(res)
      }).end()
    })
    servers[1].on('connect', (_req, socket) => {
      const tunnel = connect(site, '127.0.0.1', () => {
        socket.write('HTTP/1.1 200 OK\r\n\r\n')
        tunnel.pipe(socket).pipe(tunnel)
      })
      tunnel.on('error', () => socket.destroy())
      socket.on('error', () => tunnel.destroy())
    })
    await new Crawler(createProject('http://shop.test/', {
      proxy: { host: '127.0.0.1', port: proxy, protocol: 'http' },
      auth: { type: 'basic', username: 'u', password: 'p', cookies: 'sid=1' }
    }), sm).start()
    expect(seen).toEqual(['shop.test/ sid=1 auth', 'www.shop.test/ sid=1 auth', 'evil.test/away - -'])
  })

  it('sends no cookies while the login is "none"', async () => {
    const cookies: unknown[] = []
    const port = await serve((req, res) => {
      cookies.push(req.headers.cookie)
      html(res, '')
    })
    await new Crawler(createProject(`http://127.0.0.1:${port}/`, { auth: { type: 'none', cookies: 'sid=1' } }), sm).start()
    expect(cookies.every((cookie) => cookie === undefined)).toBe(true)
  })
})

it('tries again after HTTP 408', async () => {
  let hits = 0
  const port = await serve((_req, res) => void (++hits === 1 ? res.writeHead(408).end() : html(res, 'ok')))
  const downloader = new Downloader({ ...defaultCrawlConfig(), requestDelay: 0, retries: 1, retryDelay: 1 })
  expect((await downloader.download(`http://127.0.0.1:${port}/`)).success).toBe(true)
})

it('filters files by content when the address has no extension', () => {
  const filter = (config: object): FilterEngine =>
    new FilterEngine({ ...defaultCrawlConfig().filters, ...config }, 5, 0, 'same-host', 'http://h.test/')
  const include = filter({ includeExtensions: ['.zip', '.docx', '.mp4'] })
  const exclude = filter({ excludeExtensions: ['.zip', '.ico'] })
  const docx = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  for (const type of ['application/zip', docx, 'video/mp4']) {
    expect(include.shouldPersist('http://h.test/download?id=1', type)).toBe(true)
  }
  expect(include.shouldPersist('http://h.test/download?id=1', 'image/png')).toBe(false)
  expect(exclude.shouldPersist('http://h.test/icon', 'image/x-icon')).toBe(false)
})

describe('image lists', () => {
  it('may hold entries without a size and commas inside addresses', () => {
    expect(splitSrcset('/big.jpg 2x, /small.jpg, /w_1,h_2/c.jpg 300w,/d.jpg 1x')).toEqual([
      { url: '/big.jpg', descriptor: '2x' },
      { url: '/small.jpg', descriptor: '' },
      { url: '/w_1,h_2/c.jpg', descriptor: '300w' },
      { url: '/d.jpg', descriptor: '1x' }
    ])
    expect(rewriteHtml('<img srcset="/a.jpg, /b.jpg 2x">', 'http://h.test/', local)).toBe(
      '<img srcset="./a.jpg, ./b.jpg 2x">'
    )
    expect(toRootRelativeLinks('<img srcset="./a.jpg, ./b.jpg 2x">', '/x/index.html')).toBe(
      '<img srcset="/x/a.jpg, /x/b.jpg 2x">'
    )
  })

  it('are found and rewritten in CSS image-set()', () => {
    const css = 'a{background:image-set("/a.png" type("image/png") 1x, url("/b.png") 2x)}'
    expect(parseCss(css, 'http://h.test/').map((found) => found.url)).toEqual(['http://h.test/a.png', 'http://h.test/b.png'])
    expect(rewriteCss(css, 'http://h.test/', local)).toBe(
      'a{background:image-set("./a.png" type("image/png") 1x, url("./b.png") 2x)}'
    )
    expect(rewriteHtml('<p style="background:image-set(&quot;/a.png&quot; 1x)">', 'http://h.test/', local)).toContain(
      'image-set(&quot;./a.png&quot; 1x)'
    )
  })
})

it('leaves attributes and variables that only look like links alone', () => {
  const page = '<div x-data="menu" data-action="menu"></div><script>var data = "menu"</script>'
  expect(rewriteHtml(page, 'http://h.test/', local)).toBe(page)
  expect(rewriteHtml('<form action="/go"><img data-src="/l.png">', 'http://h.test/', local)).toBe(
    '<form action="./go"><img data-src="./l.png">'
  )
})

describe('JS rendering', () => {
  it('replays the GET answer of an address, not an earlier POST answer', () => {
    const answer = (url: string, method: string) => ({ url, method, status: 200, contentType: '', body: method })
    const answers = [answer('/a', 'POST'), answer('/a', 'GET'), answer('/b', 'POST')]
    expect(preferGetResponses(answers).map((r) => r.url + r.method)).toEqual(['/aGET', '/bPOST'])
  })

  it('keeps cookies the site renewed and uses the timeout of the project', async () => {
    let current = 'a0'
    const port = await serve((req, res) => {
      if (req.url === '/slow') return void setTimeout(() => html(res, ''), 8000)
      if (req.url === '/favicon.ico') return void res.writeHead(404).end()
      const ok = req.headers.cookie?.includes(`sid=${current}`)
      if (ok) current += 'x'
      html(res, ok ? 'member' : 'login', ok ? { 'set-cookie': `sid=${current}; Path=/` } : {})
    })
    const renderer = new JsRenderer()
    const url = `http://127.0.0.1:${port}/`
    await renderer.launch({ ...defaultCrawlConfig(), timeout: 3000, auth: { type: 'cookie', cookies: 'sid=a0' } }, url)
    try {
      expect((await renderer.render(url, 0))?.html).toContain('member')
      expect((await renderer.render(`${url}2`, 0))?.html).toContain('member')
      await expect(renderer.render(`${url}slow`, 0)).rejects.toThrow(/timeout/i)
    } finally {
      await renderer.close()
    }
  }, 60_000)
})
