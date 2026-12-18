import { loadBuffer, type CheerioAPI } from 'cheerio'
import { decode as decodeWithWhatwgEncoding, labelToName } from 'whatwg-encoding'

export function normalizeTextEncoding(
  buffer: Buffer,
  contentType: string,
  mimeType: string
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
    const text = xml ? normalizeXmlCharset($.html()) : normalizeHtmlCharset($)
    return Buffer.from(text, 'utf-8')
  }

  const text = mime.includes('css') ? decodeCss(buffer, contentType) : buffer.toString('utf-8')
  return Buffer.from(mime.includes('css') ? normalizeCssCharset(text) : text, 'utf-8')
}

function decodeCss(buffer: Buffer, contentType: string): string {
  const cssLabel = charsetFromContentType(contentType) ?? charsetFromCss(buffer)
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
    const normalized = content.replace(/charset\s*=\s*[^;\s"']+/i, 'charset=utf-8')
    if (normalized !== content) {
      meta.attr('content', normalized)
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
