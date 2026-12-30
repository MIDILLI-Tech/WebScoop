import { describe, it, expect } from 'vitest'
import { urlToFilePath, urlToApiFilePath, computeRelativePath, rewriteCss, rewriteHtml } from '../url-rewriter'

describe('urlToFilePath', () => {
  it('mirrors the URL structure under the hostname', () => {
    expect(urlToFilePath('https://example.com/images/logo.png')).toBe('example.com/images/logo.png')
  })

  it('maps extension-less and root URLs to index.html', () => {
    expect(urlToFilePath('https://example.com/')).toBe('example.com/index.html')
    expect(urlToFilePath('https://example.com/app/users')).toBe('example.com/app/users/index.html')
  })

  it('hashes query strings into the filename', () => {
    const a = urlToFilePath('https://example.com/s?b=2&a=1')
    const b = urlToFilePath('https://example.com/s?a=1&b=2')
    const plain = urlToFilePath('https://example.com/s')
    expect(a).toBe(b)
    expect(a).not.toBe(plain)
    expect(a).toMatch(/^example\.com\/s_[a-z0-9]+\/index\.html$/)
  })

  it('sanitizes illegal filename characters', () => {
    const p = urlToFilePath('https://example.com/a<b>/file name?.png')
    expect(p).not.toMatch(/[<>:"|?*]/)
    expect(p).toContain('example.com')
  })

  it('guards Windows reserved device names', () => {
    const p = urlToFilePath('https://example.com/con')
    expect(p).toBe('example.com/_con/index.html')
  })

  it('caps very long paths', () => {
    const long = 'x'.repeat(300)
    const p = urlToFilePath(`https://example.com/${long}.html`)
    expect(p.length).toBeLessThanOrEqual(240)
  })

  it('caps long names with a dot in the text', () => {
    const paths = ['a', 'b'].map((end) =>
      urlToFilePath(`https://example.com/wiki/Mr._${'long_title_'.repeat(25)}${end}`)
    )
    for (const path of paths) {
      expect(path.length).toBeLessThanOrEqual(240)
      expect(Math.max(...path.split('/').map((part) => part.length))).toBeLessThanOrEqual(120)
    }
    expect(paths[0]).not.toBe(paths[1])
  })
})

describe('urlToApiFilePath', () => {
  it('uses a matching extension for extension-less API responses', () => {
    expect(urlToApiFilePath('https://example.com/api/items', 'application/json; charset=utf-8')).toBe(
      'example.com/api/items.json'
    )
    expect(urlToApiFilePath('https://example.com/api/items?page=2', 'application/json')).toMatch(
      /^example\.com\/api\/items_[a-z0-9]+\.json$/
    )
    expect(urlToApiFilePath('https://example.com/api/notes', 'text/plain')).toBe(
      'example.com/api/notes.txt'
    )
  })

  it('keeps existing file extensions', () => {
    expect(urlToApiFilePath('https://example.com/api/feed.xml', 'application/xml')).toBe(
      'example.com/api/feed.xml'
    )
  })
})

describe('computeRelativePath', () => {
  it('walks up and across directories', () => {
    expect(computeRelativePath('example.com/a/b/page.html', 'example.com/style.css')).toBe('../../style.css')
    expect(computeRelativePath('example.com/page.html', 'example.com/img/logo.png')).toBe('./img/logo.png')
  })
})

describe('rewriteHtml', () => {
  it('rewrites absolute URLs to relative local paths', () => {
    const mapping = (url: string): string | null => {
      if (url === 'https://example.com/page') return 'example.com/page/index.html'
      if (url === 'https://example.com/style.css') return 'example.com/style.css'
      if (url === 'https://example.com/img.png') return 'example.com/img.png'
      return null
    }
    const html = rewriteHtml(
      '<link href="https://example.com/style.css"><a href="https://example.com/page"><img src="https://example.com/img.png"></a>',
      'https://example.com/page',
      mapping
    )
    expect(html).toContain('href="../style.css"')
    expect(html).toContain('href="./index.html"')
    expect(html).toContain('src="../img.png"')
  })

  it('rewrites data-opt-src of lazy images and other saved addresses', () => {
    const html = rewriteHtml(
      '<img src="/placeholder.svg" data-opt-src="https://cdn.optimole.com/example.com/img/hash.png">' +
        "<img data-opt-src='/img/local.png'>" +
        '<iframe data-opt-src="https://other.test/frame.html"></iframe>',
      'https://example.com/page',
      (url) =>
        url.startsWith('https://example.com/') || url.startsWith('https://cdn.optimole.com/')
          ? urlToFilePath(url)
          : null
    )
    expect(html).toContain('data-opt-src="../../cdn.optimole.com/example.com/img/hash.png"')
    expect(html).toContain("data-opt-src='../img/local.png'")
    expect(html).toContain('data-opt-src="https://other.test/frame.html"')
  })

  it('shows a local placeholder for images that were not saved', () => {
    let placeholderUses = 0
    const mapping = (url: string): string | null => {
      if (url === 'https://example.com/docs/page') return 'example.com/docs/page/index.html'
      if (url === 'https://example.com/saved.png') return 'example.com/saved.png'
      return null
    }
    const placeholder = (address: string): string =>
      `../../_webscoop/placeholder.svg#${encodeURIComponent(new URL(address, 'https://example.com').href)}`
    const html = rewriteHtml(
      '<img src="/missing.png" alt="missing">' +
        '<img src="/saved.png">' +
        '<img src="https://cdn.optimole.com/example.com/img/hash.png" data-opt-src="https://cdn.optimole.com/example.com/img/large.png">' +
        '<img srcset="/missing-2.png 1x, /saved.png 2x">' +
        '<video poster="/missing-poster.jpg" src="/movie.mp4"></video>' +
        '<picture><source srcset="/missing-3.webp"><img src="/saved.png"></picture>' +
        '<input type="image" src="/missing-button.png">' +
        '<a href="/missing.pdf">pdf</a><script src="/missing.js"></script><link rel="stylesheet" href="/missing.css">' +
        '<iframe src="/missing.html"></iframe>' +
        '<img src="data:image/png;base64,AAA">' +
        '<div data-background-image="url(/missing-bg.png)"></div>',
      'https://example.com/docs/page',
      mapping,
      undefined,
      {
        placeholderPath: 'example.com/_webscoop/placeholder.svg',
        onPlaceholderUsed: () => placeholderUses++
      }
    )
    expect(html).toContain(`<img src="${placeholder('/missing.png')}" alt="missing">`)
    expect(html).toContain('<img src="../../saved.png">')
    expect(html).toContain(`data-opt-src="${placeholder('https://cdn.optimole.com/example.com/img/large.png')}"`)
    expect(html).toContain(`srcset="${placeholder('/missing-2.png')} 1x, ../../saved.png 2x"`)
    expect(html).toContain(`<video poster="${placeholder('/missing-poster.jpg')}" src="/movie.mp4"></video>`)
    expect(html).toContain(`<source srcset="${placeholder('/missing-3.webp')}">`)
    expect(html).toContain(`<input type="image" src="${placeholder('/missing-button.png')}">`)
    expect(html).toContain('<a href="/missing.pdf">pdf</a>')
    expect(html).toContain('<script src="/missing.js"></script>')
    expect(html).toContain('<link rel="stylesheet" href="/missing.css">')
    expect(html).toContain('<iframe src="/missing.html"></iframe>')
    expect(html).toContain('<img src="data:image/png;base64,AAA">')
    expect(html).toContain('data-background-image="url(/missing-bg.png)"')
    expect(placeholderUses).toBe(7)
  })

  it('keeps unsaved images as URLs without a placeholder', () => {
    expect(rewriteHtml('<img src="/missing.png">', 'https://example.com/', () => null)).toBe(
      '<img src="/missing.png">'
    )
  })

  it('keeps relative links to unsaved files on their original URL path', () => {
    const rewrite = (pageUrl: string, localPath: string): string =>
      rewriteHtml('<a href="./theme#top">t</a>', pageUrl, (url) => (url === pageUrl ? localPath : null))
    // Saved one folder deeper than its URL: the raw link would shift.
    expect(rewrite('https://example.com/guide/intro', 'example.com/guide/intro/index.html')).toBe(
      '<a href="/guide/theme#top">t</a>'
    )
    expect(rewrite('https://example.com/guide/', 'example.com/guide/index.html')).toBe(
      '<a href="./theme#top">t</a>'
    )
  })

  it('leaves data:, mailto:, javascript: and anchors untouched', () => {
    const html = rewriteHtml(
      '<a href="mailto:a@b.c">m</a><a href="#top">t</a><img src="data:image/png;base64,AAA">',
      'https://example.com/',
      () => null
    )
    expect(html).toContain('mailto:a@b.c')
    expect(html).toContain('href="#top"')
    expect(html).toContain('data:image/png;base64,AAA')
  })
})

describe('special cases in pages and styles', () => {
  const lookup = (url: string): string | null =>
    url.startsWith('https://example.com/') ? urlToFilePath(url) : null

  it('ignores a <base> inside comments and scripts', () => {
    const page = 'https://example.com/docs/intro.html'
    for (const hidden of ['<!-- <base href="/"> -->', '<script>var tag = \'<base href="/">\'</script>']) {
      expect(rewriteHtml(`<head>${hidden}</head><a href="/docs/next.html">n</a>`, page, lookup)).toContain('href="./next.html"')
    }
    expect(rewriteHtml('<!-- <base href="/"> --><base href="/"><img src="a.png">', page, lookup)).toBe(
      '<!-- <base href="/"> --><base href="../index.html"><img src="./a.png">'
    )
  })

  it('ignores a <base> inside textarea and title, and leaves their text unchanged', () => {
    const page = 'https://example.com/page.html'
    const lookup = (url: string): string | null => {
      const saved = [
        'https://example.com/page.html',
        'https://example.com/x/',
        'https://example.com/x/next.html',
        'https://example.com/y/',
        'https://example.com/y/index.html',
        'https://example.com/y/next.html'
      ]
      return saved.includes(url) ? urlToFilePath(url) : null
    }
    const onlyRawBase = '<textarea><base href="/x/"></textarea><a href="/x/next.html">next</a>'
    expect(rewriteHtml(onlyRawBase, page, lookup)).toBe(
      '<textarea><base href="/x/"></textarea><a href="./x/next.html">next</a>'
    )

    const realBase = '<title><base href="/x/"></title><textarea><base href="/z/"></textarea><base href="/y/"><a href="next.html">next</a>'
    expect(rewriteHtml(realBase, page, lookup)).toBe(
      '<title><base href="/x/"></title><textarea><base href="/z/"></textarea><base href="./y/index.html"><a href="./next.html">next</a>'
    )
  })

  it('reads escaped characters in CSS addresses', () => {
    const css = (value: string): string => rewriteCss(`a{b:${value}}`, 'https://example.com/c.css', lookup)
    expect(css('url(/y\\ 8.png)')).toBe('a{b:url(./y%208.png)}')
    expect(css('url("/a\\(1\\).png")')).toBe('a{b:url("./a%281%29.png")}')
    expect(css('url(/a\\28 1\\29 .png)')).toBe('a{b:url(./a%281%29.png)}')
    expect(css('url(\\"/not-css\\")')).toBe('a{b:url(\\"/not-css\\")}')
  })
})

describe('placeholders of an earlier run', () => {
  const page = 'https://example.com/index.html'
  const image = "https://cdn.example.com/w:9/it's (1), b.png?x=1&y=2"
  const address = new URL(image).href
  const options = { placeholderPath: 'example.com/_webscoop/placeholder.svg' }
  const rewrite = (html: string, saved: boolean): string =>
    rewriteHtml(html, page, (url) => (url === page ? 'example.com/index.html' : saved && url === address ? 'cdn/b.png' : null), () => false, options)

  it('are replaced once the picture is saved', () => {
    const tag = `<img src="${address.replaceAll('&', '&amp;')}" srcset="${address.replaceAll('&', '&amp;')} 2x">`
    const first = rewrite(tag, false)
    expect(first).toMatch(/^<img src="\.\/_webscoop\/placeholder\.svg#[\w%.~-]+" srcset="\.\/_webscoop\/placeholder\.svg#[\w%.~-]+ 2x">$/)
    expect(rewrite(first, false)).toBe(first)
    expect(rewrite(first, true)).toBe('<img src="../cdn/b.png" srcset="../cdn/b.png 2x">')
  })
})

it('reads tags that only look like raw text elements', () => {
  const lookup = (url: string): string => urlToFilePath(url)
  const rewrite = (html: string): string => rewriteHtml(html, 'https://example.com/d/p.html', lookup)
  for (const start of ['<title-bar></title-bar>', '<style-guide></style-guide>', '<svg><title/></svg>', '<svg><style id="s" /></svg>']) {
    expect(rewrite(`${start}<a href="/x.html">x</a>`)).toBe(`${start}<a href="../x.html">x</a>`)
  }
  expect(rewrite('<title class="a">&lt;a href="/x.html"&gt; <a href="/x.html"></title>')).toContain('<a href="/x.html">')
})
