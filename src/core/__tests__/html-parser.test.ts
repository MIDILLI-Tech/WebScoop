import { describe, expect, it } from 'vitest'
import { parseHtml } from '../parser/html-parser'

const base = 'https://example.com/help/'

describe('parseHtml link resource types', () => {
  it('treats modulepreload, script preload and JS prefetch links as JavaScript', () => {
    const urls = parseHtml(
      '<link rel="modulepreload" href="/help/assets/app.js">' +
        '<link rel="prefetch" href="/help/assets/page.js">' +
        '<link rel="preload" as="script" href="/help/assets/vendor.js">',
      base
    )
    const scripts = urls.filter((url) => url.url.endsWith('.js'))
    expect(scripts.map((url) => url.type)).toEqual(['js', 'js', 'js'])
  })

  it('keeps stylesheets, icons and font preloads classified correctly', () => {
    const urls = parseHtml(
      '<link rel="preload stylesheet" href="/help/assets/style.css" as="style">' +
        '<link rel="icon" href="/help/icon.svg">' +
        '<link rel="preload" as="font" href="/help/font.woff2" crossorigin>',
      base
    )
    expect(urls.find((url) => url.url.endsWith('.css'))?.type).toBe('css')
    expect(urls.find((url) => url.url.endsWith('.svg'))?.type).toBe('image')
    expect(urls.find((url) => url.url.endsWith('.woff2'))?.type).toBe('font')
  })

  it('recognizes icon variants such as mask-icon as images', () => {
    const urls = parseHtml(
      '<link rel="mask-icon" href="/safari-pinned-tab.svg">' +
        '<link rel="apple-touch-icon" href="/apple-touch-icon.png">',
      base
    )
    expect(urls.find((url) => url.url.endsWith('safari-pinned-tab.svg'))?.type).toBe('image')
    expect(urls.find((url) => url.url.endsWith('apple-touch-icon.png'))?.type).toBe('image')
  })

  it('keeps prefetched data files out of the JavaScript/preload classes', () => {
    const urls = parseHtml(
      '<link rel="prefetch" href="/api/data.json">' +
        '<link rel="preload" as="fetch" href="/api/config.json">',
      base
    )
    expect(urls.find((url) => url.url.endsWith('data.json'))?.type).toBe('other')
    expect(urls.find((url) => url.url.endsWith('config.json'))?.type).toBe('other')
  })
})

describe('parseHtml lazy attributes', () => {
  it('reads Optimole data-opt-src images, frames and videos', () => {
    const urls = parseHtml(
      '<img src="data:image/svg+xml,%3Csvg%3E%3C/svg%3E" data-opt-src="https://cdn.optimole.com/example.com/img/hash.png">' +
        '<img data-opt-src="/help/photo.webp">' +
        '<iframe data-opt-src="/help/embed.html"></iframe>' +
        '<video data-opt-src="https://cdn.optimole.com/example.com/media/clip.mp4"></video>',
      base
    )
    expect(urls.find((url) => url.url.includes('hash.png'))).toMatchObject({
      url: 'https://cdn.optimole.com/example.com/img/hash.png',
      type: 'image',
      sourceAttribute: 'data-opt-src'
    })
    expect(urls.find((url) => url.url.endsWith('/help/photo.webp'))?.type).toBe('image')
    expect(urls.find((url) => url.url.endsWith('/help/embed.html'))?.type).toBe('html')
    expect(urls.find((url) => url.url.endsWith('/clip.mp4'))?.type).toBe('media')
    expect(urls.some((url) => url.url.startsWith('data:'))).toBe(false)
  })
})

it('does not take imports from comments or strings in inline scripts', () => {
  const html =
    '<script type="module">// import x from "/fake-comment.js"\n' +
    '/* export * from "/fake-block.js" */\n' +
    'const s = \'import y from "/fake-string.js"\'\nexport const ok = 1</script>' +
    '<script>// import("/fake-dynamic.js")\nimport("/real-lazy.js")</script>'
  const js = parseHtml(html, base)
    .filter((url) => url.type === 'js')
    .map((url) => new URL(url.url).pathname)
  expect(js).toEqual(['/real-lazy.js'])
})

it('leaves out links that only name a host or a service', () => {
  const urls = parseHtml(
    `<link rel="pingback" href="/xmlrpc.php"><link rel="preconnect" href="https://cdn.test/">
     <link rel="dns-prefetch" href="//fonts.test"><link rel="shortlink" href="/?p=12">
     <link rel="preconnect stylesheet" href="/s.css"><link rel="canonical" href="/page"><link href="/x">`,
    base
  )
  expect(urls.filter((url) => url.sourceAttribute === 'href').map((url) => new URL(url.url).pathname)).toEqual([
    '/s.css', '/page', '/x'
  ])
})
