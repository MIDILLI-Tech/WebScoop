import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Crawler } from '../crawler'
import { collectSitemapPages, parseSitemap } from '../sitemap'
import { StateManager } from '../state-manager'
import { defaultCrawlConfig, defaultStats, type CrawlConfig, type CrawlProject } from '../types'

const urlset = (...urls: string[]): string =>
  `<?xml version="1.0"?><urlset xmlns="x">${urls.map((url) => `<url><loc>${url}</loc></url>`).join('')}</urlset>`

describe('parseSitemap', () => {
  it('reads pages, index files and plain lists', () => {
    const xml = `<urlset><!-- <url><loc>https://a.test/old</loc></url> -->
      <url><loc> https://a.test/?a=1&amp;b=2 </loc><image:image><image:loc>https://a.test/i.png</image:loc></image:image></url>
      <url><loc><![CDATA[https://a.test/c]]></loc></url></urlset>`
    expect(parseSitemap(xml)).toEqual({ urls: ['https://a.test/?a=1&b=2', 'https://a.test/c'], isIndex: false })
    expect(parseSitemap('<sitemapindex><sitemap><loc>/s1.xml</loc></sitemap></sitemapindex>')).toEqual({
      urls: ['/s1.xml'],
      isIndex: true
    })
    expect(parseSitemap('\uFEFFhttps://a.test/1\r\nhttps://a.test/2\n').urls).toHaveLength(2)
    // Many sites answer with a normal page when there is no sitemap
    expect(parseSitemap('<html><a href="https://a.test/x">x</a></html>').urls).toEqual([])
  })

  it('reads namespace-prefixed sitemap and index files', () => {
    const urlsetXml =
      '<?xml version="1.0"?><sm:urlset xmlns:sm="http://www.sitemaps.org/schemas/sitemap/0.9" ' +
      'xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">' +
      '<sm:url><sm:loc>https://a.test/page</sm:loc>' +
      '<image:image><image:loc>https://a.test/picture.png</image:loc></image:image></sm:url></sm:urlset>'
    expect(parseSitemap(urlsetXml)).toEqual({ urls: ['https://a.test/page'], isIndex: false })

    const indexXml =
      '<sm:sitemapindex xmlns:sm="x"><sm:sitemap>' +
      '<sm:loc>https://a.test/sitemap-1.xml</sm:loc></sm:sitemap></sm:sitemapindex>'
    expect(parseSitemap(indexXml)).toEqual({ urls: ['https://a.test/sitemap-1.xml'], isIndex: true })
  })
})

it('follows index files once and skips files that fail', async () => {
  const files: Record<string, Buffer> = {
    'https://a.test/i.xml': Buffer.from(
      '<sitemapindex><loc>/i.xml</loc><loc>/s.xml.gz</loc><loc>/missing.xml</loc><loc>/broken.gz</loc></sitemapindex>'
    ),
    'https://a.test/s.xml.gz': gzipSync(urlset('https://a.test/1', 'https://a.test/1', 'mailto:x@a.test')),
    'https://a.test/broken.gz': Buffer.from([0x1f, 0x8b, 1, 2])
  }
  const asked: string[] = []
  const result = await collectSitemapPages(['https://a.test/i.xml'], async (url) => {
    asked.push(url)
    return files[url] ?? null
  })
  expect(result.pages).toEqual(['https://a.test/1'])
  expect(result.truncated).toBe(false)
  expect(asked).toHaveLength(4)
})

describe('crawling with a sitemap', () => {
  let dir: string
  let sm: StateManager
  let base: string
  let hits: string[]
  let robots: string | null
  let listed: string[]
  let onHit: (path: string) => void
  let close: () => Promise<void>

  beforeEach(async () => {
    hits = []
    robots = null
    onHit = () => {}
    const server = createServer((req, res) => {
      const path = req.url || '/'
      hits.push(path)
      onHit(path)
      const send = (type: string, body: string): void => void res.writeHead(200, { 'content-type': type }).end(body)
      if (path === '/robots.txt' && robots !== null) return send('text/plain', robots)
      if (path === '/sitemap.xml' || path === '/other.xml') return send('application/xml', urlset(...listed))
      if (path === '/') return send('text/html', '<a href="/linked">l</a>')
      if (/^\/(linked|deep|orphan|private|next)/.test(path)) return send('text/html', path === '/orphan' ? '<a href="/next">n</a>' : 'page')
      res.writeHead(404).end()
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    listed = [`${base}/`, `${base}/linked/`, `${base}/orphan`, 'https://other.test/x']
    close = () => new Promise((done) => {
      server.close(() => done())
      server.closeAllConnections()
    })
    dir = mkdtempSync(join(tmpdir(), 'webscoop-sitemap-'))
    sm = new StateManager(join(dir, 'state.db'))
  })
  afterEach(async () => {
    await close()
    sm.close()
    rmSync(dir, { recursive: true, force: true })
  })

  function project(config: Partial<CrawlConfig> = {}): CrawlProject {
    const now = new Date().toISOString()
    const created: CrawlProject = {
      id: 'p1', name: 'S', url: `${base}/`, outputDir: join(dir, 'mirror'), status: 'idle',
      config: { ...defaultCrawlConfig(), requestDelay: 0, retries: 0, useSitemap: true, ...config },
      stats: defaultStats(), createdAt: now, updatedAt: now
    }
    sm.createProject(created)
    return created
  }
  const saved = (name: string): boolean => existsSync(join(dir, 'mirror', '127.0.0.1', name, 'index.html'))

  it('saves pages that nothing links to, also from any domain', async () => {
    const crawler = new Crawler(project({ domainRestriction: 'any' }), sm)
    await crawler.start()
    expect([saved('linked'), saved('orphan'), saved('next')]).toEqual([true, true, true])
    expect(crawler.getStats().failedUrls).toBe(0)
    expect(hits.filter((path) => path.startsWith('/linked'))).toHaveLength(1)
    expect(sm.getCompletedUrls('p1').join()).not.toContain('other.test')
  })

  it('uses the address in robots.txt and keeps its rules', async () => {
    robots = `User-agent: *\nDisallow: /private\nSitemap: ${base}/other.xml`
    listed.push(`${base}/private`)
    await new Crawler(project(), sm).start()
    expect(hits).toContain('/other.xml')
    expect(hits).not.toContain('/sitemap.xml')
    expect(hits).not.toContain('/private')
    expect(saved('orphan')).toBe(true)
  })

  it('reads robots.txt only for its address when the rules are ignored', async () => {
    robots = `User-agent: *\nCrawl-delay: 20\nDisallow: /\nSitemap: ${base}/other.xml`
    await new Crawler(project({ respectRobotsTxt: false }), sm).start()
    expect(saved('orphan')).toBe(true)
  })

  it('stays within the depth and the number of pages, and is off by default', async () => {
    const first = project({ maxDepth: 1 })
    await new Crawler(first, sm).start()
    expect([saved('orphan'), saved('next')]).toEqual([true, false])
    for (const config of [{ maxPages: 1 }, { useSitemap: false }, { useSitemap: undefined }]) {
      hits = []
      const p = { ...first, config: { ...defaultCrawlConfig(), requestDelay: 0, useSitemap: true, ...config } }
      await new Crawler(p, sm).start()
      expect(hits).not.toContain('/sitemap.xml')
    }
  })

  it('is read again when the download was interrupted while reading it', async () => {
    const p = project()
    const first = new Crawler(p, sm)
    onHit = (path) => {
      if (path === '/sitemap.xml') first.cancel()
    }
    await first.start()
    expect(saved('orphan')).toBe(false)
    onHit = () => {}
    await new Crawler(p, sm).start()
    expect(saved('orphan')).toBe(true)
  })

  it('finds new pages in an update', async () => {
    const p = project()
    await new Crawler(p, sm).start()
    listed.push(`${base}/deep`)
    await new Crawler({ ...p, schedule: { enabled: false, cron: '', incrementalOnly: true } }, sm).start()
    expect(saved('deep')).toBe(true)
  })
})
