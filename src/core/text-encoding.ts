import { isUtf8 } from 'node:buffer'
import { load, loadBuffer, type CheerioAPI } from 'cheerio'
import { decode as decodeWithWhatwgEncoding, labelToName } from 'whatwg-encoding'

/** Encoding of a page as sent by the server; the browser default when none is given. */
export function pageCharset(buffer: Buffer, contentType: string): string {
  const head = buffer.subarray(0, 4096).toString('latin1')
  return (
    charsetFromContentType(contentType) ??
    /<meta\b[^>]*\bcharset\s*=\s*["']?([^;"'\s/>]+)/i.exec(head)?.[1] ??
    'windows-1252'
  )
}

/**
 * Encoding that a stylesheet or script passes to the files it imports. A file
 * without an encoding of its own uses the encoding of the page that uses it.
 */
export function inheritedCharset(
  buffer: Buffer,
  contentType: string,
  mimeType: string,
  parentCharset?: string
): string | undefined {
  const mime = mimeType.toLowerCase()
  if (mime.includes('css')) {
    return charsetFromContentType(contentType) ?? charsetFromCss(buffer) ?? parentCharset
  }
  if (/javascript|ecmascript/.test(mime)) {
    return charsetFromContentType(contentType) ?? parentCharset
  }
  return parentCharset
}

/**
 * `parentCharset` is the encoding of the page that uses the file. Browsers read
 * scripts and styles without an encoding of their own that way.
 */
export function normalizeTextEncoding(
  buffer: Buffer,
  contentType: string,
  mimeType: string,
  parentCharset?: string
): Buffer {
  const mime = mimeType.toLowerCase()
  if (mime.includes('html')) {
    const xml = mime.includes('xml')
    const $ = loadBuffer(buffer, {
      xmlMode: xml,
      encoding: {
        transportLayerEncodingLabel: charsetFromContentType(contentType) ?? undefined,
        defaultEncoding: xml ? 'UTF-8' : 'windows-1252'
      }
    })
    const html = normalizeHtmlCharset($)
    const text = xml ? normalizeXmlCharset(html) : html
    return Buffer.from(text, 'utf-8')
  }

  if (mime.includes('css')) {
    return Buffer.from(normalizeCssCharset(decodeCss(buffer, contentType, parentCharset)), 'utf-8')
  }

  // Local files have no charset header, and the converted pages are UTF-8.
  const label = charsetFromContentType(contentType) ?? (isUtf8(buffer) ? '' : parentCharset)
  const encoding = labelToName(label ?? '')
  if (/javascript|ecmascript/.test(mime) && encoding && encoding !== 'UTF-8') {
    return Buffer.from(decodeWithWhatwgEncoding(buffer, encoding), 'utf-8')
  }

  // Only HTML-like and CSS payloads are decoded and converted here. Other
  // text types (JS, JSON, SVG, XML) must keep their original bytes.
  return buffer
}

/** Normalize charset metadata on HTML that is already decoded to UTF-8. */
export function normalizeDecodedHtml(html: string): string {
  return normalizeHtmlCharset(load(html))
}

function decodeCss(buffer: Buffer, contentType: string, parentCharset?: string): string {
  const cssLabel =
    charsetFromContentType(contentType) ??
    charsetFromCss(buffer) ??
    (isUtf8(buffer) ? undefined : parentCharset)
  const cssEncoding = cssLabel ? labelToName(cssLabel) ?? 'UTF-8' : 'UTF-8'
  return decodeWithWhatwgEncoding(buffer, cssEncoding)
}

function charsetFromContentType(contentType: string): string | null {
  return contentType.match(/charset\s*=\s*["']?([^;"'\s]+)/i)?.[1] ?? null
}

function charsetFromCss(buffer: Buffer): string | null {
  const prefix = buffer.subarray(0, 128).toString('latin1')
  return prefix.match(/^@charset\s+["']([^"']+)["']\s*;/i)?.[1] ?? null
}

function normalizeHtmlCharset($: CheerioAPI): string {
  let hasCharset = false
  $('meta[charset]').each((_, element) => {
    $(element).attr('charset', 'utf-8')
    hasCharset = true
  })

  $('meta[http-equiv]').each((_, element) => {
    const meta = $(element)
    if (meta.attr('http-equiv')?.toLowerCase() !== 'content-type') return

    const content = meta.attr('content') || ''
    const charsetPattern = /charset\s*=\s*["']?([^;"'\s]+)["']?/i
    if (charsetPattern.test(content)) {
      meta.attr('content', content.replace(charsetPattern, 'charset=utf-8'))
      hasCharset = true
    }
  })

  if (!hasCharset) {
    $('head').prepend('<meta charset="utf-8">')
  }

  return $.html()
}

function normalizeXmlCharset(xml: string): string {
  return xml.replace(
    /(<\?xml\b[^>]*\bencoding\s*=\s*)(["'])[^"']+\2/i,
    '$1"UTF-8"'
  )
}

function normalizeCssCharset(css: string): string {
  const charset = /^\s*@charset\s+["'][^"']+["']\s*;/i
  if (charset.test(css)) return css.replace(charset, '@charset "UTF-8";')
  return `@charset "UTF-8";\n${css}`
}
