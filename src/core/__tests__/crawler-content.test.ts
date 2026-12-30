import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateRawSync, gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Crawler } from '../crawler'
import { resolveMirrorSite, startMirrorServer } from '../mirror-server'
import { FilterEngine } from '../filters'
import { StateManager } from '../state-manager'
import { urlToFilePath } from '../url-rewriter'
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
  dir = mkdtempSync(join(tmpdir(), 'webscoop-content-'))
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

describe('files that are easy to miss', () => {
  it('saves imports of inline scripts, srcdoc pages and lazy images', async () => {
    handler = (path, res) => {
      if (path !== '/docs/intro') {
        return send(res, path.endsWith('.js') ? 'text/javascript' : 'image/png', path.endsWith('.js') ? 'export default 1' : 'png')
      }
      html(res, `<head><link rel="preload" as="image" imagesrcset="/pre.png 2x"></head>
        <script type="module">import a from "/mod.js"; import b from "vue"</script>
        <script>import('/lazy.js'); var text = 'import "/no.js"'</script>
        <script type="application/json">"import('/data.js')"</script>
        <iframe title="t" srcdoc="<img src=&quot;/frame.png&quot;><p>&amp;lt;</p>"></iframe>
        <iframe srcdoc='<img src="../frame2.png">'></iframe>
        <img data-original="/orig.png"><img data-original="Title"><div data-bg="/bg.png"></div>
        <div data-background-image="url(/bg2.png)"></div><img data-lazy-srcset="/set.png 2x">`)
    }
    const project = { ...createProject(), url: `http://127.0.0.1:${port}/docs/intro` }
    await crawl(project)
    expect(savedFiles()).toEqual([
      'bg.png', 'bg2.png', 'docs/intro/index.html', 'frame.png', 'frame2.png', 'lazy.js', 'mod.js', 'orig.png', 'pre.png', 'set.png'
    ])
    const check = (page: string): void => {
      expect(page).toContain('srcdoc="<img src=&quot;../../frame.png&quot;><p>&amp;lt;</p>" title="t"')
      expect(page).toContain('../../frame2.png')
      expect(page).toContain('data-original="../../orig.png"')
      expect(page).toContain('data-original="Title"')
      expect(page).toContain('data-bg="../../bg.png"')
      expect(page).toContain('url(../../bg2.png)')
      expect(page).toContain('imagesrcset="../../pre.png 2x"')
      expect(page).not.toContain('from "/mod.js"')
    }
    check(read('docs/intro/index.html'))
    // An update must not change links that are local already
    await crawl({ ...project, schedule: { enabled: false, cron: '', incrementalOnly: true } })
    check(read('docs/intro/index.html'))
  })
})

describe('names of saved files', () => {
  it('follow the content for addresses without an extension', async () => {
    handler = (path, res) => {
      if (path === '/') {
        return html(res, `<img src="/avatar/1"><link rel="stylesheet" href="/css2?family=A">
          <link rel="stylesheet" href="/style.php"><a href="/download/5">zip</a><a href="/docs/2.1">docs</a>`)
      }
      if (path === '/avatar/1') return send(res, 'image/png', 'PNG')
      if (path === '/download/5') return send(res, 'application/zip', 'ZIP')
      if (path === '/docs/2.1') return html(res, 'docs')
      send(res, 'text/css', 'a{}')
    }
    const project = createProject()
    await crawl(project)
    expect(savedFiles()).toEqual([
      'avatar/1.png', expect.stringMatching(/^css2_\w+\.css$/), 'docs/2.1/index.html',
      'download/5.zip', 'index.html', 'style.php.css'
    ])
    expect(read('index.html')).toContain('src="./avatar/1.png"')

    // Scripts may still ask the mirror server for the original address.
    const server = await startMirrorServer((await resolveMirrorSite(project.outputDir, project.url))!)
    const answer = await fetch(new URL('/avatar/1', server.url))
    expect(answer.headers.get('content-type')).toBe('image/png')
    await answer.text()
    await server.close()
  })

  it('stay inside the output folder and can be opened on Windows', () => {
    expect(urlToFilePath('http://h.test/..%2F..%2F..%2Fevil.js')).toBe('h.test/.._.._.._evil.js')
    expect(urlToFilePath('http://h.test/a/..%5C..%5Cevil.js')).toBe('h.test/a/.._.._evil.js')
    expect(urlToFilePath('http://h.test/wiki/Inc./x.png')).toBe('h.test/wiki/Inc_/x.png')
  })
})

describe('links', () => {
  it('treats the address the start page redirects to as the same site', async () => {
    handler = (path, res) => {
      const other = `http://localhost:${port}`
      if (path === '/') {
        res.writeHead(302, { location: `${other}/home` })
        return void res.end()
      }
      html(res, path === '/home' ? `<a href="${other}/two.html">two</a><a href="tel:123">call</a>` : 'two')
    }
    await crawl(createProject())
    expect(savedFiles()).toEqual(['index.html', 'two.html'])
    expect(read('index.html')).toContain('href="./two.html"')
    // The missing /favicon.ico is no failure, and tel: is no download.
    expect(sm.getUrlStats('p1')).toMatchObject({ completed: 2, failed: 0, skipped: 1 })
  })

  it('reads quoted CSS addresses, SVG files and noscript, but not visible text', async () => {
    handler = (path, res) => {
      if (path === '/') {
        return html(res, `<style>a{background:url("/my pic (1).png")}</style><img src="/art/a.svg">
          <noscript><img src="/lazy.png"></noscript><p title="x"">&lt;a href="/lazy.png"&gt; url(/lazy.png)</p><a href="/art/b.html"">b</a>`)
      }
      if (path === '/art/a.svg') return send(res, 'image/svg+xml', '<svg><image xlink:href="/in.png"/></svg>')
      if (path === '/art/b.html') return html(res, 'b')
      send(res, 'image/png', 'PNG')
    }
    await crawl(createProject())
    expect(savedFiles()).toEqual([
      'art/a.svg', 'art/b.html', 'in.png', 'index.html', 'lazy.png', 'my pic (1).png'
    ])
    const page = read('index.html')
    expect(page).toContain('url("./my%20pic%20%281%29.png")')
    expect(page).toContain('<img src="./lazy.png">')
    expect(page).toContain('&lt;a href="/lazy.png"&gt; url(/lazy.png)')
    expect(page).toContain('href="./art/b.html"')
    expect(read('art/a.svg')).toContain('xlink:href="../in.png"')
  })
})

describe('images that are not saved', () => {
  it('shows one local placeholder in saved pages', async () => {
    handler = (path, res) => {
      if (path === '/') {
        return html(
          res,
          '<img src="/missing.png" alt="missing">' +
            '<img src="https://cdn.optimole.com/example.com/img/hash.png" srcset="https://cdn.optimole.com/example.com/img/hash-2x.png 2x">' +
            '<a href="/missing.png">file</a>'
        )
      }
      res.writeHead(404)
      res.end()
    }
    await crawl(createProject())
    expect(savedFiles()).toEqual(['_webscoop/placeholder.svg', 'index.html'])
    const page = read('index.html')
    const link = (url: string): string => `./_webscoop/placeholder.svg#${encodeURIComponent(url)}`
    const cdn = 'https://cdn.optimole.com/example.com/img/'
    expect(page).toContain(`<img src="${link(`http://127.0.0.1:${port}/missing.png`)}" alt="missing">`)
    expect(page).toContain(`<img src="${link(`${cdn}hash.png`)}" srcset="${link(`${cdn}hash-2x.png`)} 2x">`)
    expect(page).toContain('<a href="/missing.png">file</a>')
    expect(read('_webscoop/placeholder.svg')).toContain('<svg xmlns="http://www.w3.org/2000/svg"')
  })

  it('keeps the address of images that the user excluded from the download', async () => {
    handler = (path, res) => {
      if (path === '/') return html(res, '<img src="/pic.png">')
      send(res, 'image/png', 'PNG')
    }
    const filters = { ...defaultCrawlConfig().filters, excludeExtensions: ['.png'] }
    await crawl(createProject({ filters }))
    expect(hits).toEqual(['/'])
    expect(savedFiles()).toEqual(['index.html'])
    expect(read('index.html')).toContain('src="/pic.png"')
  })

  it('shows an image that a retry saved instead of its placeholder', async () => {
    let broken = true
    handler = (path, res) => {
      if (path === '/') return html(res, '<img src="/pic.png">')
      if (!broken) return send(res, 'image/png', 'PNG')
      res.writeHead(503)
      res.end()
    }
    const project = createProject({ retries: 0 })
    await crawl(project)
    expect(read('index.html')).toContain('src="./_webscoop/placeholder.svg#')
    broken = false
    sm.resetFailedUrls('p1')
    await crawl(project)
    expect(read('index.html')).toContain('<img src="./pic.png">')
  })

  it('downloads images of a CDN that is allowed later, also when the page did not change', async () => {
    let cdnPages = 0
    handler = (path, res, req) => {
      if ((req.headers.host || '').startsWith('localhost')) {
        if (path === '/page.html') cdnPages++
        return send(res, 'image/png', 'PNG')
      }
      if (req.headers['if-none-match'] === '"1"') {
        res.writeHead(304)
        res.end()
        return
      }
      const cdn = `http://localhost:${port}`
      html(res, `<img src="data:," data-opt-src="${cdn}/w:auto/pic.png"><a href="${cdn}/page.html">cdn</a>`, { etag: '"1"' })
    }
    const project = createProject({}, true)
    await crawl(project)
    expect(read('index.html')).toContain('data-opt-src="./_webscoop/placeholder.svg#')
    project.config.allowedAssetDomains = ['localhost']
    await crawl(project)
    expect(read('index.html')).toMatch(/data-opt-src="\.\.\/localhost[^"]*\/w_auto\/pic\.png"/)
    expect(cdnPages).toBe(0)
  })
})

describe('allowed CDN domains', () => {
  it('downloads files from allowed CDN domains but keeps pages restricted', async () => {
    const cdnHits: string[] = []
    handler = (path, res, req) => {
      const host = (req.headers.host || '').split(':')[0]
      if (host === 'localhost') {
        cdnHits.push(path)
        if (path === '/theme/style.css') return send(res, 'text/css', 'body{background:url(../img/bg.png)}')
        if (path === '/theme/app.js') return send(res, 'text/javascript', 'console.log(1)')
        if (path.endsWith('.png')) return send(res, 'image/png', 'PNG')
        return html(res, '<a href="/page.html">cdn page</a>')
      }
      if (path === '/') {
        return html(
          res,
          `<link rel="stylesheet" href="http://localhost:${port}/theme/style.css">` +
            `<script src="http://localhost:${port}/theme/app.js"></script>` +
            `<img src="http://localhost:${port}/img/hash.png" srcset="http://localhost:${port}/img/hash-2x.png 2x">` +
            `<a href="http://localhost:${port}/page.html">cdn page</a>` +
            `<iframe src="http://localhost:${port}/frame.html"></iframe>` +
            '<a href="/deep/one.html">one</a>'
        )
      }
      if (path === '/deep/one.html') return html(res, '<a href="/deep/two.html">two</a>')
      if (path === '/deep/two.html') {
        return html(res, `<img src="http://localhost:${port}/img/deep.png">`)
      }
      res.writeHead(404)
      res.end()
    }
    await crawl(createProject({ allowedAssetDomains: ['localhost'] }))
    const mirror = join(dir, 'mirror')
    const page = readFileSync(join(mirror, '127.0.0.1', 'index.html'), 'utf-8')
    expect(page).toContain('href="../localhost/theme/style.css"')
    expect(page).toContain('src="../localhost/theme/app.js"')
    expect(page).toContain('src="../localhost/img/hash.png"')
    expect(page).toContain('srcset="../localhost/img/hash-2x.png 2x"')
    expect(page).toContain(`href="http://localhost:${port}/page.html"`)
    expect(page).toContain(`src="http://localhost:${port}/frame.html"`)
    expect(readFileSync(join(mirror, 'localhost', 'theme', 'style.css'), 'utf-8')).toContain(
      'body{background:url(../img/bg.png)}'
    )
    expect(existsSync(join(mirror, 'localhost', 'theme', 'app.js'))).toBe(true)
    expect(existsSync(join(mirror, 'localhost', 'img', 'hash.png'))).toBe(true)
    expect(existsSync(join(mirror, 'localhost', 'img', 'hash-2x.png'))).toBe(true)
    expect(existsSync(join(mirror, 'localhost', 'img', 'bg.png'))).toBe(true)
    expect(existsSync(join(mirror, 'localhost', 'img', 'deep.png'))).toBe(true)
    expect(existsSync(join(mirror, 'localhost', 'page.html'))).toBe(false)
    expect(cdnHits).not.toContain('/page.html')
    expect(cdnHits).not.toContain('/frame.html')
  })
})

describe('filters', () => {
  const filter = (config: object, seed = 'http://h.test/', domain: 'same-host' | 'same-domain' = 'same-host') =>
    new FilterEngine({ ...defaultCrawlConfig().filters, ...config }, 5, 0, domain, seed)

  it('match extensions as typed and by content', () => {
    const pdf = filter({ includeExtensions: ['PDF'] })
    expect(pdf.shouldPersist('http://h.test/a.pdf', 'application/pdf')).toBe(true)
    expect(pdf.shouldPersist('http://h.test/get.php?id=1', 'application/pdf')).toBe(true)
    expect(pdf.shouldPersist('http://h.test/a.pdf', 'text/html')).toBe(false)
    expect(pdf.shouldCrawl('http://h.test/docs/2.1', 0)).toBe(true)
  })

  it('do not treat two IP addresses as the same domain', () => {
    const lan = filter({}, 'http://192.168.1.5/', 'same-domain')
    expect(lan.shouldCrawl('http://192.168.1.5/a', 0)).toBe(true)
    expect(lan.shouldCrawl('http://10.7.1.5/', 0)).toBe(false)
  })
})

describe('server answers', () => {
  it('unpacks raw deflate and upper-case encodings', async () => {
    handler = (path, res) => {
      const start = path === '/'
      res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': start ? 'GZIP' : 'deflate' })
      res.end(start ? gzipSync('<a href="/b.html">b</a>') : deflateRawSync('raw deflate'))
    }
    await crawl(createProject())
    expect(read('b.html')).toContain('raw deflate')
  })

  it('waits as long as Retry-After asks', async () => {
    const times: number[] = []
    handler = (_path, res) => {
      times.push(Date.now())
      if (times.length > 1) return html(res, 'ok')
      res.writeHead(429, { 'retry-after': '1' })
      res.end()
    }
    await crawl(createProject({ retries: 1, retryDelay: 10 }))
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(950)
  })
})

describe('later runs', () => {
  it('counts pages of the interrupted run for the page limit', async () => {
    handler = (path, res) =>
      html(res, path === '/' ? '<a href="/a.html">a</a><a href="/b.html">b</a>' : path)
    const project = createProject({ maxPages: 2, concurrency: 1 })
    await crawl(project)
    sm.addUrl('p1', `${project.url}b.html`, project.url, 1)
    sm.updateUrlStatus('p1', `${project.url}b.html`, 'pending')
    await crawl(project)
    expect(savedFiles()).toEqual(['a.html', 'index.html'])
  })

  it('updates keep the saved copy of a failing page and retry failed ones', async () => {
    let run = 1
    handler = (path, res, req) => {
      if (path === '/') {
        if (req.headers['if-none-match']) return void res.writeHead(304).end()
        return html(res, '<a href="/a.html">a</a><a href="/late.html">late</a>', { etag: '"1"' })
      }
      if (path === (run === 1 ? '/late.html' : '/a.html')) return send(res, 'text/plain', 'down', 500)
      html(res, path)
    }
    const project = createProject({}, true)
    await crawl(project)
    expect(savedFiles()).toEqual(['a.html', 'index.html'])
    run = 2
    await crawl(project)
    expect(savedFiles()).toEqual(['a.html', 'index.html', 'late.html'])
    expect(sm.getSavedFiles('p1').map((file) => file.localPath.split('/').pop()).sort()).toEqual([
      'a.html', 'index.html', 'late.html'
    ])
  })

  it('does not stay "crawling" when a run breaks off', async () => {
    const project = createProject()
    vi.spyOn(sm, 'clearProjectUrls').mockImplementation(() => {
      throw new Error('disk full')
    })
    const crawler = new Crawler(project, sm)
    const events: string[] = []
    crawler.on('crawl-event', (event) => events.push(event.type))
    await expect(crawler.start()).rejects.toThrow('disk full')
    expect(sm.getProject('p1')?.status).toBe('error')
    expect(events).toContain('crawl-error')
  })
})

describe('JS rendering', () => {
  it('survives dialogs, polling pages and cookies the browser refuses, and keeps the delay', async () => {
    const cookies: string[] = []
    const times: number[] = []
    handler = (path, res, req) => {
      if (path === '/poll') return void setTimeout(() => res.end('1'), 200)
      cookies.push(req.headers.cookie ?? '')
      times.push(Date.now())
      html(res, path === '/'
        ? '<script>alert(1);document.write(\'<a href="/poll.html">p</a>\')</script>'
        : '<script>document.write("JS"+"OK");setInterval(()=>fetch("/poll"),100)</script>')
    }
    const project = createProject({
      enableJsRendering: true, jsRenderWaitTime: 0, concurrency: 1, requestDelay: 1500,
      auth: { type: 'cookie', cookies: '__Secure-a=1; plain=2' }
    })
    const started = Date.now()
    await crawl(project)
    expect(read('poll.html')).toContain('JSOK')
    expect(cookies[0]).toContain('plain=2')
    expect(times[0] - started).toBeGreaterThanOrEqual(1400)
  }, 90_000)
})

it('reads scripts and styles without an encoding in that of their page', async () => {
  handler = (path, res) => {
    if (path === '/') {
      return send(res, 'text/html', '<meta charset="windows-1254"><script src="/old.js"></script><script src="/new.js"></script><link rel="stylesheet" href="/s.css">')
    }
    // 0xFE is "ş" in windows-1254
    if (path === '/new.js') return send(res, 'text/javascript', 'var a = "ş"')
    send(res, path === '/old.js' ? 'text/javascript' : 'text/css', Buffer.from(path === '/old.js' ? 'var a = "\xfe"' : 'a::after{content:"\xfe"}', 'latin1'))
  }
  await crawl(createProject())
  expect(read('old.js')).toBe('var a = "ş"')
  expect(read('new.js')).toBe('var a = "ş"')
  expect(read('s.css')).toContain('content:"ş"')
})

it('keeps the page encoding for changed imports and nested styles in an update', async () => {
  let version = 1
  handler = (path, res, req) => {
    if (path === '/') {
      const etag = '"page-1"'
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { etag })
        res.end()
        return
      }
      res.writeHead(200, { 'content-type': 'text/html', etag })
      res.end(
        '<meta charset="windows-1254"><script src="/app.js"></script>' +
          '<link rel="stylesheet" href="/style.css">'
      )
      return
    }
    if (path === '/style.css') return send(res, 'text/css', '@import "/nested.css";\n')
    // 0xFE is "ş" and 0xFD is "ı" in windows-1254
    const word = version === 1 ? Buffer.from([0xfe]) : Buffer.from([0xfe, 0xfd])
    if (path === '/nested.css') {
      return send(res, 'text/css', Buffer.concat([Buffer.from('a{content:"'), word, Buffer.from('"}')]))
    }
    if (path === '/app.js') {
      return send(res, 'text/javascript', Buffer.concat([Buffer.from('var b="'), word, Buffer.from('"')]))
    }
    res.writeHead(404)
    res.end()
  }
  const project = createProject()
  await crawl(project)
  expect(read('app.js')).toContain('"ş"')
  expect(read('nested.css')).toContain('"ş"')

  version = 2
  await crawl({ ...project, schedule: { enabled: false, cron: '', incrementalOnly: true } })
  expect(read('app.js')).toContain('"şı"')
  expect(read('nested.css')).toContain('"şı"')
})

it('keeps saved pages in an incremental run when the page limit is smaller', async () => {
  let version = 1
  handler = (path, res) => {
    if (path === '/') return html(res, '<a href="/a.html">a</a><a href="/b.html">b</a>')
    if (path === '/a.html') return html(res, version === 1 ? 'a1' : 'a2')
    if (path === '/b.html') return html(res, 'b')
    res.writeHead(404)
    res.end()
  }
  const project = createProject()
  await crawl(project)
  expect(savedFiles()).toEqual(['a.html', 'b.html', 'index.html'])

  version = 2
  const limited = {
    ...project,
    config: { ...project.config, maxPages: 1, concurrency: 1 },
    schedule: { enabled: false, cron: '', incrementalOnly: true }
  }
  await crawl(limited)
  expect(read('a.html')).toContain('a2')
  expect(read('b.html')).toContain('b')
  expect(sm.getUrlStats('p1')).toMatchObject({ completed: 3, skipped: 1 })
  expect(sm.getUrlsByStatus('p1', 'skipped').map((entry) => new URL(entry.url).pathname)).toEqual([
    '/favicon.ico'
  ])
})

it('keeps the depth limit and optional files when pages are not saved', async () => {
  handler = (path, res) => {
    const next: Record<string, string> = { '/': '/a', '/a': '/b', '/b': '/c' }
    html(res, `<a href="${next[path] ?? '/'}">next</a>`)
  }
  const project = createProject({ maxDepth: 1, filters: { ...defaultCrawlConfig().filters, excludeExtensions: ['.html'] } })
  const crawler = new Crawler(project, sm)
  await crawler.start()
  expect(hits).toEqual(['/', '/a'])
  // The missing favicon.ico was only a guess
  expect(crawler.getStats().failedUrls).toBe(0)
})
