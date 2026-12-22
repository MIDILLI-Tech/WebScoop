import { describe, expect, it } from 'vitest'
import { JsRenderer, buildBrowserArgs, isCapturableApiContentType } from '../renderer'

describe('JsRenderer', () => {
  it('reports an error instead of silently returning null when not started', async () => {
    await expect(new JsRenderer().render('https://example.com', 0)).rejects.toThrow(
      'JS renderer is not started'
    )
  })
})

describe('buildBrowserArgs', () => {
  it('keeps the Chromium sandbox enabled by default', () => {
    const args = buildBrowserArgs({})
    expect(args).not.toContain('--no-sandbox')
    expect(args).not.toContain('--disable-setuid-sandbox')
  })

  it('disables the sandbox only when explicitly requested', () => {
    const args = buildBrowserArgs({ chromiumNoSandbox: true })
    expect(args).toContain('--no-sandbox')
    expect(args).toContain('--disable-setuid-sandbox')
  })

  it('adds the proxy server argument when a proxy is configured', () => {
    const args = buildBrowserArgs({
      proxy: { host: '127.0.0.1', port: 8080, protocol: 'http' }
    })
    expect(args).toContain('--proxy-server=http://127.0.0.1:8080')
  })
})

describe('isCapturableApiContentType', () => {
  it.each([
    'application/json',
    'application/json; charset=utf-8',
    'application/problem+json',
    'text/plain',
    'text/csv; charset=utf-8',
    'application/xml',
    'application/atom+xml',
    'text/javascript',
    'application/javascript',
    'application/x-www-form-urlencoded'
  ])('accepts text-like API content type %s', (contentType) => {
    expect(isCapturableApiContentType(contentType)).toBe(true)
  })

  it.each(['', 'image/png', 'application/octet-stream', 'video/mp4', 'application/pdf'])(
    'rejects binary or missing content type %s',
    (contentType) => {
      expect(isCapturableApiContentType(contentType)).toBe(false)
    }
  )
})
