import { load, type CheerioAPI } from 'cheerio'
import type { DiscoveredUrl, ResourceType } from '../types'
import { guessResourceType } from '../filters'
import { findImports } from './js-parser'
import { parseSrcset } from './srcset-parser'
import { findCssUrls, refreshTarget } from '../url-rewriter'

/** Lazy loaders also keep other values in these, so only image names count. */
const LAZY_IMAGE_ATTRIBUTES = ['data-original', 'data-lazy', 'data-bg', 'data-background-image']
const IMAGE_NAME = /\.(png|jpe?g|gif|svg|webp|avif|bmp|ico)([?#]|$)/i

/** Links for browsers and services: a host to connect to, or another name of the page. */
const TECHNICAL_RELATIONS = new Set(['preconnect', 'dns-prefetch', 'pingback', 'shortlink'])

export function parseHtml(html: string, baseUrl: string): DiscoveredUrl[] {
  // scriptingEnabled: false also reads the fallback content of <noscript>
  const $ = load(html, { scriptingEnabled: false })
  const urls: DiscoveredUrl[] = []
  const base = resolveBaseUrl($, baseUrl)

  // <a href> and image map areas
  $('a[href], area[href]').each((_, el) => {
    const href = $(el).attr('href')
    if (href) push(urls, href, 'html', base, 'href')
  })

  // <link href> (stylesheets, icons, preload, modulepreload, prefetch)
  $('link[href]').each((_, el) => {
    const href = $(el).attr('href')
    const relAttr = ($(el).attr('rel') || '').toLowerCase()
    if (!href) return
    const rel = relAttr.split(/\s+/).filter(Boolean)
    if (rel.includes('stylesheet')) push(urls, href, 'css', base, 'href')
    else if (rel.some((token) => token.includes('icon'))) push(urls, href, 'image', base, 'href')
    else if (rel.includes('modulepreload')) push(urls, href, 'js', base, 'href')
    else if (rel.includes('preload') || rel.includes('prefetch')) {
      const as = ($(el).attr('as') || '').toLowerCase()
      // Vite/VitePress emit <link rel="prefetch" href="...js"> without `as`,
      // and data prefetches use as="fetch". Infer from the URL when `as` does
      // not name a known resource kind so files are downloaded as-is instead
      // of being rendered as pages by the headless browser.
      const byAs = as ? asToType(as) : 'other'
      const type = byAs !== 'other' ? byAs : guessLinkResourceType(href, base)
      push(urls, href, type, base, 'href')
    } else if (rel.length === 0 || !rel.every((token) => TECHNICAL_RELATIONS.has(token))) {
      push(urls, href, 'other', base, 'href')
    }
  })

  // <script src>
  $('script[src]').each((_, el) => {
    const src = $(el).attr('src')
    if (src) push(urls, src, 'js', base, 'src')
  })

  // Files that a script in the page imports
  $('script:not([src])').each((_, el) => {
    const type = ($(el).attr('type') || '').trim().toLowerCase()
    if (type && type !== 'module' && !type.endsWith('javascript')) return
    for (const url of findImports($(el).text(), type === 'module')) push(urls, url, 'js', base, 'import')
  })

  // <link rel="preload" as="image" imagesrcset>
  $('link[imagesrcset]').each((_, el) => {
    for (const entry of parseSrcset($(el).attr('imagesrcset') || '')) {
      push(urls, entry, 'image', base, 'srcset')
    }
  })

  // Page written inside the attribute; its links resolve like those outside
  $('iframe[srcdoc]').each((_, el) => {
    const inner = parseHtml($(el).attr('srcdoc') || '', base)
    urls.push(...inner.filter((found) => found.sourceAttribute !== 'implicit'))
  })

  // <img src> and <img srcset>
  $('img').each((_, el) => {
    const src = $(el).attr('src')
    if (src) push(urls, src, 'image', base, 'src')
    const srcset = $(el).attr('srcset')
    if (srcset) {
      for (const entry of parseSrcset(srcset)) {
        push(urls, entry, 'image', base, 'srcset')
      }
    }
  })

  // Pictures and frames that a script loads when they scroll into view.
  // Optimole and similar lazy loaders keep the real address in data-opt-src.
  $('[data-src], [data-lazy-src], [data-opt-src], [data-srcset], [data-lazy-srcset]').each((_, el) => {
    const type = $(el).is('iframe') ? 'html' : $(el).is('video, audio') ? 'media' : 'image'
    for (const name of ['data-src', 'data-lazy-src', 'data-opt-src']) {
      const src = $(el).attr(name)
      if (src && !$(el).is('script')) push(urls, src, type, base, name)
    }
    for (const name of ['data-srcset', 'data-lazy-srcset']) {
      for (const entry of parseSrcset($(el).attr(name) || '')) push(urls, entry, 'image', base, 'srcset')
    }
  })
  for (const name of LAZY_IMAGE_ATTRIBUTES) {
    $(`[${name}]`).each((_, el) => {
      const value = $(el).attr(name) || ''
      const images = /url\(/i.test(value) ? findCssUrls(value) : IMAGE_NAME.test(value) ? [value] : []
      for (const image of images) push(urls, image, 'image', base, name)
    })
  }

  // <meta http-equiv="refresh"> forwards to another page
  $('meta[http-equiv="refresh" i]').each((_, el) => {
    const target = refreshTarget($(el).attr('content') || '')
    if (target) push(urls, target, 'html', base, 'content')
  })

  // <picture> <source srcset>
  $('picture source[srcset]').each((_, el) => {
    const srcset = $(el).attr('srcset')
    if (srcset) {
      for (const entry of parseSrcset(srcset)) {
        push(urls, entry, 'image', base, 'srcset')
      }
    }
  })

  // <video>, <audio>, <source>
  $('video[src], audio[src]').each((_, el) => {
    const src = $(el).attr('src')
    if (src) push(urls, src, 'media', base, 'src')
  })
  $('video[poster]').each((_, el) => {
    const poster = $(el).attr('poster')
    if (poster) push(urls, poster, 'image', base, 'poster')
  })
  $('source[src]').each((_, el) => {
    const src = $(el).attr('src')
    if (src) push(urls, src, 'media', base, 'src')
  })

  // Subtitles
  $('track[src]').each((_, el) => {
    const src = $(el).attr('src')
    if (src) push(urls, src, 'other', base, 'src')
  })

  // Image buttons and old-style page backgrounds
  $('input[type="image" i][src]').each((_, el) => {
    const src = $(el).attr('src')
    if (src) push(urls, src, 'image', base, 'src')
  })
  $('[background]').each((_, el) => {
    const background = $(el).attr('background')
    if (background) push(urls, background, 'image', base, 'background')
  })

  // Icon sprites and pictures used by inline SVG
  $('svg use, svg image').each((_, el) => {
    const href = $(el).attr('href') || $(el).attr('xlink:href')
    if (href) push(urls, href, 'image', base, 'href')
  })

  // <iframe src> and <frame src>
  $('iframe[src], frame[src]').each((_, el) => {
    const src = $(el).attr('src')
    if (src) push(urls, src, 'html', base, 'src')
  })

  // <object data>
  $('object[data]').each((_, el) => {
    const data = $(el).attr('data')
    if (data) push(urls, data, 'other', base, 'data')
  })

  // <embed src>
  $('embed[src]').each((_, el) => {
    const src = $(el).attr('src')
    if (src) push(urls, src, 'other', base, 'src')
  })

  // <meta content> for og:image, twitter:image
  $('meta[content]').each((_, el) => {
    const property = $(el).attr('property') || $(el).attr('name') || ''
    const content = $(el).attr('content') || ''
    if (/og:image|twitter:image|msapplication-TileImage/i.test(property)) {
      if (content.startsWith('http') || content.startsWith('/')) {
        push(urls, content, 'image', base, 'content')
      }
    }
  })

  // Inline style attributes with url()
  $('[style]').each((_, el) => {
    const style = $(el).attr('style')
    if (style) {
      for (const url of findCssUrls(style)) push(urls, url, 'image', base, 'style')
    }
  })

  // <style> blocks
  $('style').each((_, el) => {
    const css = $(el).text()
    if (css) {
      for (const url of findCssUrls(css)) push(urls, url, 'image', base, 'style')
      for (const m of css.matchAll(/@import\s+(['"])([^'"]+)\1/gi)) {
        push(urls, m[2], 'css', base, 'style')
      }
    }
  })

  // Favicon
  if (!urls.some((u) => u.sourceAttribute === 'href' && /favicon/i.test(u.url))) {
    push(urls, '/favicon.ico', 'image', base, 'implicit')
  }

  return urls
}

function resolveBaseUrl($: CheerioAPI, pageUrl: string): string {
  const baseTag = $('base[href]').first().attr('href')
  if (baseTag) {
    try {
      return new URL(baseTag, pageUrl).toString()
    } catch { /* fall through */ }
  }
  return pageUrl
}

function push(
  urls: DiscoveredUrl[],
  rawUrl: string,
  type: ResourceType,
  base: string,
  attr: string
): void {
  const trimmed = rawUrl.trim()
  if (!trimmed) return
  if (trimmed.startsWith('data:') || trimmed.startsWith('javascript:') || trimmed.startsWith('mailto:')) return
  if (trimmed.startsWith('#')) return

  try {
    const resolved = new URL(trimmed, base).toString()
    urls.push({ url: resolved, type, sourceUrl: base, sourceAttribute: attr })
  } catch {
    // skip invalid URLs
  }
}

function asToType(as: string): ResourceType {
  switch (as) {
    case 'style': return 'css'
    case 'script': return 'js'
    case 'image': return 'image'
    case 'font': return 'font'
    case 'video': case 'audio': return 'media'
    default: return 'other'
  }
}

function guessLinkResourceType(rawUrl: string, base: string): ResourceType {
  try {
    return guessResourceType(new URL(rawUrl, base).toString())
  } catch {
    return 'other'
  }
}
