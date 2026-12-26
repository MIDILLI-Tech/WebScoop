import { describe, expect, it } from 'vitest'
import { normalizeDecodedHtml, normalizeTextEncoding } from '../text-encoding'

describe('normalizeTextEncoding', () => {
  it('decodes Windows-1252 HTML and declares UTF-8 after conversion', () => {
    const source = '<html><head><meta charset="windows-1252"></head><body>Grüße, Straße</body></html>'
    const input = Buffer.from(source, 'latin1')

    const result = normalizeTextEncoding(input, 'text/html; charset=windows-1252', 'text/html')
      .toString('utf-8')

    expect(result).toContain('Grüße, Straße')
    expect(result).toContain('<meta charset="utf-8">')
    expect(result).not.toContain('windows-1252')
  })

  it('detects an HTML meta charset when the response has none', () => {
    const source = '<meta http-equiv="Content-Type" content="text/html; charset=windows-1252"><p>Grüße</p>'
    const input = Buffer.from(source, 'latin1')

    const result = normalizeTextEncoding(input, 'text/html', 'text/html').toString('utf-8')

    expect(result).toContain('Grüße')
    expect(result).toContain('charset=utf-8')
  })

  it('prefers the HTTP charset over a conflicting HTML meta charset', () => {
    const source = '<meta charset="windows-1252"><p>Grüße</p>'
    const input = Buffer.from(source, 'utf-8')

    const result = normalizeTextEncoding(input, 'text/html; charset=utf-8', 'text/html').toString('utf-8')

    expect(result).toContain('Grüße')
    expect(result).toContain('<meta charset="utf-8">')
  })

  it('detects a legacy encoding when neither headers nor markup declare one', () => {
    const source = '<html><head></head><body>Grüße, Straße</body></html>'
    const input = Buffer.from(source, 'latin1')

    const result = normalizeTextEncoding(input, 'text/html', 'text/html').toString('utf-8')

    expect(result).toContain('Grüße, Straße')
    expect(result).toContain('<meta charset="utf-8">')
  })

  it('adds a UTF-8 declaration when HTML has no charset metadata', () => {
    const input = Buffer.from('<!doctype html><html><head></head><body>Grüße</body></html>', 'utf-8')

    const result = normalizeTextEncoding(input, 'text/html; charset=utf-8', 'text/html').toString('utf-8')

    expect(result).toContain('<head><meta charset="utf-8"></head>')
    expect(result).toContain('Grüße')
  })

  it('decodes and normalizes a Windows-1252 CSS stylesheet', () => {
    const input = Buffer.from('@charset "windows-1252";\n/* Grüße */', 'latin1')

    const result = normalizeTextEncoding(input, 'text/css', 'text/css')
      .toString('utf-8')

    expect(result).toBe('@charset "UTF-8";\n/* Grüße */')
  })

  it('does not re-decode already-decoded renderer HTML', () => {
    const html =
      '<html><head><meta charset="windows-1252"></head><body><p>Grüße, Straße</p></body></html>'

    const result = normalizeDecodedHtml(html)

    expect(result).toContain('Grüße, Straße')
    expect(result).toContain('<meta charset="utf-8">')
    expect(result).not.toContain('windows-1252')
  })

  it('converts scripts whose header names another charset', () => {
    const input = Buffer.from('var label = "Grüße";', 'latin1')

    const result = normalizeTextEncoding(
      input,
      'text/javascript; charset=windows-1252',
      'text/javascript'
    )

    expect(result.toString('utf-8')).toBe('var label = "Grüße";')
    expect(normalizeTextEncoding(input, 'text/plain; charset=windows-1252', 'text/plain')).toBe(input)
  })

  it('does not duplicate an existing UTF-8 content-type meta', () => {
    const source =
      '<html><head><meta http-equiv="Content-Type" content="text/html; charset=utf-8"></head><body>Grüße</body></html>'

    const result = normalizeTextEncoding(Buffer.from(source, 'utf-8'), 'text/html', 'text/html')
      .toString('utf-8')

    expect(result.match(/http-equiv="Content-Type"/gi)?.length).toBe(1)
    expect(result).not.toContain('<meta charset="utf-8">')
  })

  it('normalizes quoted charset values in content-type meta', () => {
    const source =
      '<html><head><meta http-equiv="Content-Type" content="text/html; charset=\'windows-1252\'"></head><body>Grüße</body></html>'
    const input = Buffer.from(source, 'latin1')

    const result = normalizeTextEncoding(input, 'text/html', 'text/html').toString('utf-8')

    expect(result).toContain('Grüße')
    expect(result).not.toContain('windows-1252')
    expect(result.toLowerCase()).toContain('charset=utf-8')
  })
})
