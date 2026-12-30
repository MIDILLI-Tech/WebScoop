import { URL } from 'node:url'
import { posix } from 'node:path'
import { originalImageAddress, withOriginalAddress } from './image-placeholder'
import { splitSrcset } from './parser/srcset-parser'

type UrlLookup = (url: string) => string | null
/** `fromPath` is the local file that relative links are resolved against. */
type LocalLinkCheck = (rawUrl: string, fromPath: string) => boolean

interface RewriteContext {
  /** URL that links resolve against. */
  baseUrl: string
  /** Local file that rewritten links are relative to; null when not saved. */
  fromPath: string | null
  urlToLocalPath: UrlLookup
  isLocalLink?: LocalLinkCheck
  placeholderPath?: string | null
  isImageWanted?: (url: string) => boolean
  onPlaceholderUsed?: () => void
}

export interface RewriteOptions {
  /** Output-root path of the image shown when a picture was not saved. */
  placeholderPath?: string | null
  /** False for pictures that the user chose not to download; they keep their address. */
  isImageWanted?: (url: string) => boolean
  /** Called when a picture is replaced by the placeholder. */
  onPlaceholderUsed?: () => void
}

function createContext(
  baseUrl: string,
  urlToLocalPath: UrlLookup,
  isLocalLink?: LocalLinkCheck,
  options: RewriteOptions = {}
): RewriteContext {
  return {
    baseUrl,
    fromPath: urlToLocalPath(baseUrl),
    urlToLocalPath,
    isLocalLink,
    placeholderPath: options.placeholderPath,
    isImageWanted: options.isImageWanted,
    onPlaceholderUsed: options.onPlaceholderUsed
  }
}

/**
 * Rewrites all URLs in HTML content from absolute to relative local paths.
 * This is the key to making downloaded sites work offline.
 *
 * `isLocalLink` marks links that an earlier run already rewrote; they are kept.
 * With `options.placeholderPath`, pictures that were not saved show a local
 * placeholder image instead of pointing to the original site.
 */
export function rewriteHtml(
  html: string,
  pageUrl: string,
  urlToLocalPath: UrlLookup,
  isLocalLink?: LocalLinkCheck,
  options: RewriteOptions = {}
): string {
  let context = createContext(pageUrl, urlToLocalPath, isLocalLink, options)

  const base = context.fromPath
    ? resolveLocalBase(html, pageUrl, context.fromPath, urlToLocalPath, !!isLocalLink)
    : null
  if (base) {
    context = { ...context, baseUrl: base.url, fromPath: base.localPath }
  }

  const result = rewriteTags(html, context)
  return base ? replaceBaseHref(result, base.href) : result
}

function rewriteTags(html: string, context: RewriteContext): string {
  return html.replace(MARKUP, (part, rawTag?: string) => {
    // Scripts and styles need special rewriting; other raw-text elements stay as they are.
    if (part.startsWith('<!--') || (rawTag && !/^(?:script|style)$/i.test(rawTag))) return part
    return rewriteMarkup(part, context)
  })
}

/**
 * Comments, whole <script>, <style> and raw-text elements, and single tags.
 * Text between them is left alone: a page may show an example such as
 * href="/about". Unclosed raw-text elements run to the end, as in a browser.
 * <title-bar> is not a <title>, and <title/> in an SVG has no content.
 */
export const MARKUP =
  /<!--[\s\S]*?-->|<(script|style|textarea|title|xmp|noembed|noframes)(?=[\s/>])(?:[^>]*[^>/])?>[\s\S]*?(?:<\/\1\s*>|(?![\s\S]))|<[a-z](?:=(?:\s*"[^"]*"|\s*'[^']*'|(?!\s*["']))|[^=>])*>|<[a-z][^>]*>/gi

const TAG_LINK =
  /((?:href|src|poster|background|data-(?:original|lazy|bg|background-image|opt-src)|(?<![\w:@.-])(?:data|action))\s*=\s*)(?:"([^"<>]*)"|'([^'<>]*)')/gi
/** In scripts, "data = 'menu'" is a variable. */
const SCRIPT_LINK = /((?:href|src|poster|background)\s*=\s*)(?:"([^"<>]*)"|'([^'<>]*)')/gi

const SRCDOC = /(\ssrcdoc\s*=\s*)(?:"([^"]*)"|'([^']*)')/i

function rewriteMarkup(markup: string, context: RewriteContext): string {
  // <iframe srcdoc="..."> holds a page of its own, rewritten once on its own
  const srcdoc = /^<iframe\b/i.test(markup) ? SRCDOC.exec(markup) : null
  if (srcdoc) {
    const [attribute, prefix, double, single] = srcdoc
    const inner = rewriteAttribute(double, single, (value) => rewriteTags(value, context))
    const tag = rewriteMarkup(markup.replace(attribute, ''), context)
    return tag.replace(/^<iframe/i, (open) => open + prefix + inner)
  }

  let result = markup
  const tag = /^<([a-z][\w:-]*)/i.exec(markup)?.[1]?.toLowerCase() ?? ''

  // Rewrite tag attributes: href, src, poster, data, action, background.
  // The <base> tag itself is replaced last.
  // Names such as data-src and data-opt-src count too, but x-data and data-action hold no address.
  const attrPattern = /^<script/i.test(markup) ? SCRIPT_LINK : TAG_LINK
  result = result.replace(
    attrPattern,
    (_full, prefix: string, double: string | undefined, single: string | undefined, offset: number, whole: string) => {
      const attribute = attributeNameAt(whole, offset, prefix)
      const rawValue = double ?? single ?? ''
      // A url(...) value is rewritten by the CSS pass, not as one plain address.
      const image =
        isImageAttribute(tag, attribute, markup, rawValue) && !/^\s*(?:url|image-set)\s*\(/i.test(rawValue)
      return prefix + rewriteAttribute(double, single, (value) => rewriteUrl(value.trim(), context, image))
    }
  )

  // Rewrite srcset
  const srcsetPattern = /(srcset\s*=\s*)(?:"([^"<>]*)"|'([^'<>]*)')/gi
  result = result.replace(srcsetPattern, (_full, prefix, double, single) =>
    prefix + rewriteAttribute(double, single, (value) => rewriteSrcset(value, context))
  )

  // Rewrite @import "file.css" in <style> blocks, then url() everywhere
  result = result.replace(
    /(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi,
    (_full, open, css, close) => open + rewriteCssImports(css, context) + close
  )
  result = rewriteCssUrls(result, context)

  // Rewrite meta content with image URLs
  const metaPattern = /(<meta[^>]+content\s*=\s*['"])([^'"]+)(['"][^>]*>)/gi
  result = result.replace(metaPattern, (full, prefix, content, suffix) => {
    if (/^https?:\/\//i.test(content)) {
      const value = decodeAttribute(content)
      const rewritten = rewriteUrl(value, context)
      return rewritten === value ? full : `${prefix}${encodeAttribute(rewritten)}${suffix}`
    }
    return full
  })

  // Rewrite the target of <meta http-equiv="refresh">
  result = result.replace(/<meta\b[^>]*>/gi, (tag) => {
    if (!/http-equiv\s*=\s*["']?refresh/i.test(tag)) return tag
    return tag.replace(/(\scontent\s*=\s*)(?:"([^"]*)"|'([^']*)')/i, (_full, prefix, double, single) =>
      prefix +
      rewriteAttribute(double, single, (value) => {
        const target = refreshTarget(value)
        return target ? value.replace(target, () => rewriteUrl(target, context)) : value
      })
    )
  })
  return dropCorsAttributes(result)
}

/** Full attribute name of a match; "src=" can start inside "data-src=". */
function attributeNameAt(text: string, offset: number, prefix: string): string {
  const head = text.slice(0, offset + prefix.length)
  return /([\w:-]+)\s*=\s*$/.exec(head)?.[1]?.toLowerCase() ?? ''
}

const LAZY_SRC_DATA = new Set(['data-src', 'data-lazy-src', 'data-opt-src'])
const LAZY_PICTURE_DATA = new Set(['data-original', 'data-lazy', 'data-bg', 'data-background-image'])
const LAZY_SRC_NON_IMAGE_TAGS = new Set(['iframe', 'video', 'audio', 'source', 'script'])
/** Lazy loaders put other text in data-original and data-bg; only names count. */
const IMAGE_NAME = /\.(png|jpe?g|gif|svg|webp|avif|bmp|ico)([?#]|$)/i

/** True when the attribute holds a picture, not a page, script or media file. */
function isImageAttribute(tag: string, attribute: string, markup: string, value: string): boolean {
  if (attribute === 'src') {
    return tag === 'img' || (tag === 'input' && /\stype\s*=\s*["']?image\b/i.test(markup))
  }
  if (attribute === 'poster') return tag === 'video'
  if (LAZY_SRC_DATA.has(attribute)) return !LAZY_SRC_NON_IMAGE_TAGS.has(tag)
  return LAZY_PICTURE_DATA.has(attribute) && IMAGE_NAME.test(value)
}

/** Address in the content of a refresh tag such as "0; url=/next.html". */
export function refreshTarget(content: string): string | null {
  return /^\s*[\d.]*\s*[;,]\s*url\s*=\s*["']?([^"']+?)["']?\s*$/i.exec(content)?.[1] ?? null
}

/** Browsers block file:// scripts, styles and images that ask for a CORS check. */
function dropCorsAttributes(html: string): string {
  return html.replace(/<(?:script|link|img|video|audio)\b[^>]*>/gi, (tag) =>
    /\s(?:src|href)\s*=\s*["']\.\.?\//i.test(tag)
      ? tag.replace(/\s(?:crossorigin|integrity)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?(?=[\s/>])/gi, '')
      : tag
  )
}

/** Skip comments and raw-text elements, where a <base> has no effect. */
const BASE_TAG =
  /(<base\b[^>]*?\shref\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))|<!--[\s\S]*?-->|<(script|style|textarea|title|xmp|noembed|noframes)(?=[\s/>])(?:[^>]*[^>/])?>[\s\S]*?(?:<\/\5\s*>|(?![\s\S]))/gi

function findBaseTag(html: string): RegExpExecArray | undefined {
  for (const match of html.matchAll(BASE_TAG)) if (match[1]) return match
  return undefined
}

/** Value of the page's <base href>; empty when it has none. */
export function getBaseHref(html: string): string {
  const match = findBaseTag(html)
  return match ? decodeAttribute(match[2] ?? match[3] ?? match[4] ?? '').trim() : ''
}

export function replaceBaseHref(html: string, href: string): string {
  const match = findBaseTag(html)
  if (!match) return html
  const end = match.index + match[0].length
  return `${html.slice(0, match.index)}${match[1]}"${encodeAttribute(href)}"${html.slice(end)}`
}

export interface LocalBase {
  /** URL that relative links of the page resolve against. */
  url: string
  /** Local file (saved or not) in the folder that stands for that URL. */
  localPath: string
  /** Value for the saved page's <base href>. */
  href: string
}

/**
 * Local counterpart of a page's <base href>. The tag is kept because scripts
 * load files relative to it, so every rewritten link must be relative to its
 * folder instead of the page's own folder.
 */
export function resolveLocalBase(
  html: string,
  pageUrl: string,
  pageLocalPath: string,
  urlToLocalPath: UrlLookup,
  alreadyLocal = false
): LocalBase | null {
  const raw = getBaseHref(html)
  if (!raw) return null
  const pagePath = pageLocalPath.replace(/\\/g, '/')

  try {
    if (alreadyLocal && raw.startsWith('.')) {
      let localPath = posix.join(posix.dirname(pagePath), safeDecode(raw))
      if (localPath.endsWith('/')) localPath += 'index.html'
      const urlPath = localPath.split('/').slice(1, -1).map((part) => `${encodeURIComponent(part)}/`)
      return { url: new URL(`/${urlPath.join('')}`, pageUrl).toString(), localPath, href: raw }
    }

    const url = new URL(raw, pageUrl)
    if (!/^https?:$/.test(url.protocol)) return null
    const folderUrl = new URL('.', url).toString()
    const saved = urlToLocalPath(folderUrl)
    const localPath = saved ?? urlToFilePath(folderUrl)
    const href = computeRelativePath(pagePath, localPath)
    return {
      url: url.toString(),
      localPath,
      href: saved ? href : href.slice(0, href.lastIndexOf('/') + 1)
    }
  } catch {
    return null
  }
}

/** Apply `rewrite` to a quoted attribute value; unchanged values stay as they are. */
function rewriteAttribute(
  double: string | undefined,
  single: string | undefined,
  rewrite: (value: string) => string
): string {
  const quote = double !== undefined ? '"' : "'"
  const raw = double ?? single ?? ''
  const value = decodeAttribute(raw)
  const rewritten = rewrite(value)
  return quote + (rewritten === value ? raw : encodeAttribute(rewritten)) + quote
}

const NAMED_ENTITIES: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' }

/** Attribute values are HTML-escaped (?a=1&amp;b=2) but URLs are not. */
function decodeAttribute(value: string): string {
  return value.replace(/&(?:(amp|quot|apos|lt|gt)|#(\d{1,6})|#x([\da-f]{1,5}));/gi, (_full, name, dec, hex) =>
    name
      ? NAMED_ENTITIES[name.toLowerCase()]
      : String.fromCodePoint(dec ? parseInt(dec, 10) : parseInt(hex, 16))
  )
}

function encodeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

/**
 * Rewrites all url() references in CSS content.
 */
export function rewriteCss(
  css: string,
  cssUrl: string,
  urlToLocalPath: UrlLookup,
  isLocalLink?: LocalLinkCheck
): string {
  const context = createContext(cssUrl, urlToLocalPath, isLocalLink)
  return rewriteCssUrls(rewriteCssImports(css, context), context)
}

/** Rewrites `@import "file.css"`; the url() form is covered by rewriteCssUrls. */
function rewriteCssImports(css: string, context: RewriteContext): string {
  return css.replace(
    /(@import\s+)(['"])([^'"]+)\2/gi,
    (_full, prefix, quote, value) => `${prefix}${quote}${rewriteUrl(value.trim(), context)}${quote}`
  )
}

/**
 * url(plain) or url("quoted"); plain ones hold spaces and brackets only as "\ "
 * or "\(". One that starts with \" is part of a string in a script.
 */
const CSS_URL =
  /url\(\s*(?:(&quot;|&#39;|['"])([^\n]*?)\1|(?!\\["'])((?:\\[\da-f]{1,6}\s|\\[^\n]|[^'")\s\\])+))\s*\)/gi

/** CSS writes special characters as "\(" or as their code, "\28 ". */
export function unescapeCss(value: string): string {
  return value.replace(/\\(?:([\da-f]{1,6})\s?|([^\n]))/gi, (_full, code, char) => {
    if (!code) return char
    const point = parseInt(code, 16)
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : '\uFFFD'
  })
}

/** image-set("a.png" 1x, "b.png" 2x), where addresses need no url(). */
const IMAGE_SET =
  /(image-set\()((?:[^()"']|"[^"\n]*"|'[^'\n]*'|\((?:[^()"']|"[^"\n]*"|'[^'\n]*')*\))*)\)/gi
/** Strings of an image-set; those inside type("...") and url("...") are skipped. */
const IMAGE_SET_STRING =
  /\((?:[^()"']|"[^"\n]*"|'[^'\n]*')*\)|(&quot;|&#39;|['"])([^\n]*?)\1/gi

/** Addresses of all url() and image-set() references in CSS. */
export function findCssUrls(css: string): string[] {
  const inImageSets = [...css.matchAll(IMAGE_SET)].flatMap((set) =>
    [...set[2].matchAll(IMAGE_SET_STRING)].map((match) => match[2])
  )
  return [...css.matchAll(CSS_URL)]
    .map((match) => match[2] ?? match[3])
    .concat(inImageSets)
    .filter(Boolean)
    .map(unescapeCss)
}

function rewriteCssUrls(content: string, context: RewriteContext): string {
  const rewrite = (value: string): string | null => {
    const address = unescapeCss(decodeAttribute(value))
    const rewritten = rewriteUrl(address, context)
    return rewritten === address ? null : rewritten.replace(/[\s"'()\\]/g, encodeLinkChar)
  }
  const withImageSets = content.replace(IMAGE_SET, (_full, open, set: string) =>
    `${open}${set.replace(IMAGE_SET_STRING, (full, quote, value) => {
      if (!value) return full
      const rewritten = rewrite(value)
      return rewritten === null ? full : `${quote}${rewritten}${quote}`
    })})`
  )
  // Quotes inside style="..." attributes are written as &quot;
  return withImageSets.replace(
    CSS_URL,
    (full, quote = '', quoted, plain) => {
      const rawUrl = quoted ?? plain
      if (!rawUrl) return full
      const rewritten = rewrite(rawUrl)
      return rewritten === null ? full : `url(${quote}${rewritten}${quote})`
    }
  )
}

function rewriteSrcset(srcset: string, context: RewriteContext): string {
  return splitSrcset(srcset)
    .map(({ url, descriptor }) => `${rewriteUrl(url, context, true)} ${descriptor}`.trim())
    .join(', ')
}

/** Local image that stands in for a picture that was not saved. */
function placeholderLink(context: RewriteContext, imageUrl: string): string | null {
  if (!context.placeholderPath || !context.fromPath) return null
  if (context.isImageWanted && !context.isImageWanted(imageUrl)) return null
  context.onPlaceholderUsed?.()
  return withOriginalAddress(computeRelativePath(context.fromPath, context.placeholderPath), imageUrl)
}

function rewriteUrl(link: string, context: RewriteContext, image = false): string {
  const { baseUrl, fromPath, urlToLocalPath, isLocalLink } = context
  if (!link) return link
  // A placeholder of an earlier run: the picture may have been saved since
  const rawUrl = originalImageAddress(link) ?? link
  if (rawUrl.startsWith('data:') || rawUrl.startsWith('javascript:') || rawUrl.startsWith('mailto:')) {
    return rawUrl
  }
  if (rawUrl.startsWith('#')) return rawUrl
  if (fromPath && isLocalLink?.(rawUrl, fromPath)) return rawUrl

  try {
    const target = new URL(rawUrl, baseUrl)
    const hash = target.hash.replace(/['()]/g, encodeLinkChar)
    const absoluteUrl = target.toString()
    target.hash = ''
    const localPath = urlToLocalPath(target.toString())
    if (!localPath) {
      const placeholder = image ? placeholderLink(context, absoluteUrl) : null
      return placeholder ?? anchorUnsavedLink(rawUrl, absoluteUrl, fromPath)
    }

    // Keep #section: it selects a heading, or an icon inside an SVG sprite
    return (fromPath ? computeRelativePath(fromPath, localPath) : localPath) + hash
  } catch {
    return rawUrl
  }
}

const encodeLinkChar = (char: string): string =>
  `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`

/**
 * A page such as /docs/intro is saved one folder deeper (docs/intro/index.html),
 * which would shift its relative links to files that were not saved. Make those
 * root-relative so they keep pointing to the original URL path.
 */
function anchorUnsavedLink(
  rawUrl: string,
  absoluteUrl: string,
  pageLocalPath: string | null
): string {
  if (!pageLocalPath || !/^\.\.?\//.test(rawUrl)) return rawUrl
  const target = new URL(absoluteUrl)
  const pagePath = pageLocalPath.replace(/\\/g, '/').split('/').slice(1).join('/')
  const fromSavedPage = new URL(rawUrl, new URL(`/${pagePath}`, target.origin))
  if (fromSavedPage.pathname === target.pathname) return rawUrl
  return target.pathname + target.search + target.hash
}

/**
 * Compute the relative link from `from` file to `to` file.
 * Both paths should be relative to the output root (using / separators).
 */
export function computeRelativePath(from: string, to: string): string {
  const fromDir = posix.dirname(from.replace(/\\/g, '/'))
  const toNorm = to.replace(/\\/g, '/')
  let relative = posix.relative(fromDir, toNorm)
  if (!/^\.\.?\//.test(relative)) relative = './' + relative
  // Characters that a link or an unquoted CSS url() would not read as a file name
  return relative.replace(/[%#?\s"'()]/g, encodeLinkChar)
}

/**
 * Convert a URL to a local file path (relative to output dir).
 * This creates a directory structure that mirrors the URL structure.
 */
export function urlToFilePath(url: string): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return sanitizeFilename(url)
  }

  const host = parsed.hostname
  // Decoded per segment: an encoded slash (%2F, %5C) must stay part of a name,
  // or "/..%2F..%2Ffile" would be saved outside the output folder.
  let pathname = parsed.pathname
    .split('/')
    .map((segment) => safeDecode(segment).replace(/[\\/]/g, '_'))
    .join('/')

  // Handle query strings by hashing them into the filename
  if (parsed.search) {
    const hash = simpleHash(canonicalQuery(parsed))
    const ext = posix.extname(pathname)
    if (ext) {
      pathname = pathname.slice(0, -ext.length) + '_' + hash + ext
    } else {
      pathname += '_' + hash
    }
  }

  // If path ends with / or has no extension, assume it's an index page
  if (pathname.endsWith('/') || posix.extname(pathname).length < 2) {
    pathname = posix.join(pathname, 'index.html')
  }

  // Build local path: hostname/path
  let localPath = posix.join(host, pathname)

  // Sanitize each path segment
  localPath = localPath
    .split('/')
    .map(sanitizeFilename)
    .join('/')

  // Limit total path length
  if (localPath.length > 240) {
    const ext = shortExtension(localPath)
    localPath = localPath.slice(0, 200) + '_' + simpleHash(localPath) + ext
  }

  return localPath
}

/**
 * Local path for a captured XHR/fetch response. Extension-less API URLs map to
 * a file with an extension that matches the response (for example
 * `/api/items` → `host/api/items.json`) instead of an `index.html` page.
 */
export function urlToApiFilePath(url: string, contentType = ''): string {
  const mime = contentType.split(';')[0].trim().toLowerCase()
  const ext = mime.includes('json')
    ? '.json'
    : mime.includes('xml')
      ? '.xml'
      : mime.includes('html')
        ? '.html'
        : mime.includes('javascript')
          ? '.js'
          : '.txt'

  const base = urlToFilePath(url)
  if (base.endsWith('/index.html') && ext !== '.html') {
    return base.slice(0, -'/index.html'.length) + ext
  }
  return base
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function canonicalQuery(parsed: URL): string {
  const params = [...parsed.searchParams.entries()]
  params.sort(([a], [b]) => a.localeCompare(b))
  return new URLSearchParams(params).toString()
}

/** In "Mr._Smith_goes_to_..." the text after the dot is no extension to keep. */
function shortExtension(name: string): string {
  const ext = posix.extname(name)
  return ext.length <= 20 ? ext : ''
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

function sanitizeFilename(name: string): string {
  // Remove characters not allowed in file names
  // eslint-disable-next-line no-control-regex -- intentional: strip control chars
  let sanitized = name.replace(/[<>:"|?*\x00-\x1f]/g, '_')
  // Windows cannot open folders whose name ends with a dot or space
  sanitized = sanitized.replace(/[. ]+$/, (end) => '_'.repeat(end.length))
  // Windows reserved device names (CON, NUL, COM1, ...)
  if (WINDOWS_RESERVED.test(sanitized)) {
    sanitized = '_' + sanitized
  }
  // Limit segment length
  if (sanitized.length > 100) {
    const ext = shortExtension(sanitized)
    sanitized = sanitized.slice(0, 80) + '_' + simpleHash(sanitized) + ext
  }
  return sanitized || '_'
}

function simpleHash(str: string): string {
  let hash = 0
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0
  }
  return Math.abs(hash).toString(36).slice(0, 8)
}
