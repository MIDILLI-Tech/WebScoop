import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, expect, it } from 'vitest'
import { JsRenderer, buildBrowserArgs, isCapturableApiContentType } from '../renderer'
import { defaultCrawlConfig } from '../types'

const chromium = await JsRenderer.findChromiumPath()

it.skipIf(!chromium)('reports the address of a page that was opened by a meta refresh', async () => {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=windows-1254' })
    if (req.url === '/') return res.end('<meta http-equiv="refresh" content="0;url=/en/home#top">')
    res.end('<a href="next.html">n</a><script>if (location.pathname === "/app") history.pushState({}, "", "/x/y")</script>')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const renderer = new JsRenderer()
  try {
    await renderer.launch(defaultCrawlConfig(), base)
    const [refreshed, app] = await Promise.all([renderer.render(`${base}/`, 0), renderer.render(`${base}/app`, 0)])
    expect(refreshed?.html).toContain('next.html')
    expect(refreshed?.finalUrl).toBe(`${base}/en/home`)
    expect(refreshed?.charset).toBe('windows-1254')
    expect(app?.finalUrl).toBe(`${base}/app`)
  } finally {
    await renderer.close()
    server.close()
    server.closeAllConnections()
  }
}, 40_000)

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
