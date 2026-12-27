import { describe, it, expect } from 'vitest'
import { FilterEngine, guessResourceType } from '../filters'
import type { FilterConfig } from '../types'

function config(overrides: Partial<FilterConfig> = {}): FilterConfig {
  return {
    includePatterns: [],
    excludePatterns: [],
    includeExtensions: [],
    excludeExtensions: [],
    includeMimeTypes: [],
    excludeMimeTypes: [],
    ...overrides
  }
}

describe('guessResourceType', () => {
  it('maps extensions to resource types', () => {
    expect(guessResourceType('https://example.com/a.png')).toBe('image')
    expect(guessResourceType('https://example.com/a.css')).toBe('css')
    expect(guessResourceType('https://example.com/a.js')).toBe('js')
    expect(guessResourceType('https://example.com/a.woff2')).toBe('font')
    expect(guessResourceType('https://example.com/a.mp4')).toBe('media')
  })

  it('prefers content type over extension', () => {
    expect(guessResourceType('https://example.com/a', 'text/html; charset=utf-8')).toBe('html')
    expect(guessResourceType('https://example.com/a.bin', 'image/png')).toBe('image')
  })

  it('treats extension-less routes as other', () => {
    expect(guessResourceType('https://example.com/app/users')).toBe('other')
  })
})

describe('FilterEngine domain restriction', () => {
  it('same-host blocks subdomains', () => {
    const f = new FilterEngine(config(), 3, 0, 'same-host', 'https://example.com/')
    expect(f.isDomainAllowed('example.com')).toBe(true)
    expect(f.isDomainAllowed('sub.example.com')).toBe(false)
    expect(f.isDomainAllowed('other.com')).toBe(false)
  })

  it('same-domain allows subdomains including multi-label suffixes', () => {
    const f = new FilterEngine(config(), 3, 0, 'same-domain', 'https://example.com/')
    expect(f.isDomainAllowed('sub.example.com')).toBe(true)
    expect(f.isDomainAllowed('other.com')).toBe(false)

    const tr = new FilterEngine(config(), 3, 0, 'same-domain', 'https://example.com.tr/')
    expect(tr.isDomainAllowed('www.example.com.tr')).toBe(true)
    expect(tr.isDomainAllowed('example.com')).toBe(false)
  })

  it('any allows everything', () => {
    const f = new FilterEngine(config(), 3, 0, 'any', 'https://example.com/')
    expect(f.isDomainAllowed('cdn.other.net')).toBe(true)
  })

  it('caps recursion on other domains when maxExternalDepth is set', () => {
    const f = new FilterEngine(config(), 10, 0, 'any', 'https://example.com/', 1)
    expect(f.shouldCrawl('https://other.net/a', 1)).toBe(true)
    expect(f.shouldCrawl('https://other.net/a', 2)).toBe(false)
    expect(f.shouldCrawl('https://www.example.com/a', 5)).toBe(true)
    expect(f.isExternal('https://other.net/a')).toBe(true)
    expect(f.isExternal('https://www.example.com/a')).toBe(false)
  })
})

describe('FilterEngine.shouldCrawl', () => {
  const f = new FilterEngine(
    config({
      excludeExtensions: ['.zip'],
      includePatterns: ['example\\.com']
    }),
    2,
    0,
    'same-host',
    'https://example.com/'
  )

  it('respects max depth', () => {
    expect(f.shouldCrawl('https://example.com/a', 2)).toBe(true)
    expect(f.shouldCrawl('https://example.com/a', 3)).toBe(false)
  })

  it('applies extension excludes', () => {
    expect(f.shouldCrawl('https://example.com/file.zip', 1)).toBe(false)
    expect(f.shouldCrawl('https://example.com/file.html', 1)).toBe(true)
  })

  it('visits pages behind extension includes without saving them', () => {
    const images = new FilterEngine(config({ includeExtensions: ['.png'] }), 3, 0, 'same-host', 'https://example.com/')
    expect(images.shouldCrawl('https://example.com/gallery.html', 1)).toBe(true)
    expect(images.shouldPersist('https://example.com/gallery.html', 'text/html')).toBe(false)
    expect(images.shouldCrawl('https://example.com/app.js', 1)).toBe(false)
  })

  it('applies include patterns', () => {
    expect(f.shouldCrawl('https://evil.com/page', 1)).toBe(false)
  })

  it('rejects non-http protocols and invalid URLs', () => {
    expect(f.shouldCrawl('ftp://example.com/a', 1)).toBe(false)
    expect(f.shouldCrawl('not a url', 1)).toBe(false)
  })
})

describe('FilterEngine.shouldDownloadByMime', () => {
  it('honors include and exclude mime lists', () => {
    const f = new FilterEngine(
      config({ includeMimeTypes: ['text/html'], excludeMimeTypes: ['video/'] }),
      3,
      0,
      'same-host',
      'https://example.com/'
    )
    expect(f.shouldDownloadByMime('text/html; charset=utf-8')).toBe(true)
    expect(f.shouldDownloadByMime('application/json')).toBe(false)
    expect(f.shouldDownloadByMime('video/mp4')).toBe(false)
  })
})

describe('FilterEngine.shouldPersist', () => {
  it('with includeExtensions, keeps only listed extensions', () => {
    const f = new FilterEngine(
      config({ includeExtensions: ['.html', '.css'] }),
      3,
      0,
      'same-host',
      'https://example.com/'
    )
    expect(f.shouldPersist('https://example.com/a.html', 'text/html')).toBe(true)
    expect(f.shouldPersist('https://example.com/a.js', 'text/javascript')).toBe(false)
    // extension-less HTML inferred from mime still persists
    expect(f.shouldPersist('https://example.com/b', 'text/html')).toBe(true)
  })
})

describe('FilterEngine country domains and fonts', () => {
  it('does not treat a suffix such as edu.tr as the domain of the site', () => {
    const allowed = (seed: string, host: string): boolean =>
      new FilterEngine(config(), 3, 0, 'same-domain', `https://${seed}/`).isDomainAllowed(host)
    expect(allowed('www.metu.edu.tr', 'cs.metu.edu.tr')).toBe(true)
    expect(allowed('www.metu.edu.tr', 'www.other.edu.tr')).toBe(false)
    expect(allowed('www.ankara.bel.tr', 'www.izmir.bel.tr')).toBe(false)
    expect(allowed('www.a.gov.pl', 'www.b.gov.pl')).toBe(false)
    expect(allowed('www.example.de', 'shop.example.de')).toBe(true)
  })

  it('filters fonts by their own format', () => {
    const woff2 = ['https://example.com/f.woff2', 'font/woff2'] as const
    const engine = (o: Partial<FilterConfig>): FilterEngine =>
      new FilterEngine(config(o), 3, 0, 'any', 'https://example.com/')
    expect(engine({ excludeExtensions: ['.ttf'] }).shouldPersist(...woff2)).toBe(true)
    expect(engine({ excludeExtensions: ['.woff2'] }).shouldPersist(...woff2)).toBe(false)
    expect(engine({ includeExtensions: ['.ttf'] }).shouldPersist(...woff2)).toBe(false)
    expect(engine({ includeExtensions: ['.woff2'] }).shouldPersist('https://example.com/font?id=1', 'font/woff2')).toBe(true)
  })
})
