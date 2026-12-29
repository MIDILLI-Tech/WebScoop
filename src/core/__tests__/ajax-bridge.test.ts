import { describe, expect, it } from 'vitest'
import { buildAjaxBridgeScript, injectAjaxBridge, type AjaxBridgeEntry } from '../ajax-bridge'

const ITEMS: AjaxBridgeEntry = {
  url: 'https://example.com/api/items',
  status: 200,
  contentType: 'application/json; charset=utf-8',
  body: JSON.stringify({ items: [{ id: 1, name: 'Alpha Widget' }] })
}

const STATS: AjaxBridgeEntry = {
  url: 'https://example.com/api/stats?full=1',
  status: 200,
  contentType: 'application/json',
  body: JSON.stringify({ visits: 42 })
}

function runBridge(
  script: string,
  options: { fetch?: (...args: unknown[]) => Promise<unknown> } = {}
): { win: Record<string, any>; fetchCalls: unknown[][] } {
  const fetchCalls: unknown[][] = []
  const originalFetch =
    options.fetch ||
    ((...args: unknown[]) => {
      fetchCalls.push(args)
      return Promise.resolve({ passthrough: true })
    })

  class FakeXHR extends EventTarget {
    sent = false
    opened = false
    aborted = false
    open(): void {
      this.opened = true
    }
    send(): void {
      this.sent = true
    }
    abort(): void {
      this.aborted = true
      this.dispatchEvent(new Event('abort'))
    }
    getResponseHeader(): string | null {
      return null
    }
    getAllResponseHeaders(): string {
      return 'x-real: 1\r\n'
    }
  }

  const win: Record<string, any> = {
    fetch: originalFetch,
    XMLHttpRequest: FakeXHR,
    location: { href: 'file:///C:/mirror/example.com/index.html' }
  }

  const fn = new Function('window', 'URL', 'Response', 'Event', 'setTimeout', script)
  fn(win, URL, Response, Event, setTimeout)
  return { win, fetchCalls }
}

describe('AJAX offline bridge', () => {
  it('returns an empty script when there are no entries', () => {
    expect(buildAjaxBridgeScript([])).toBe('')
    expect(injectAjaxBridge('<html><head></head></html>', [])).toBe('<html><head></head></html>')
  })

  it('injects the script right after <head>', () => {
    const html = injectAjaxBridge('<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>', [ITEMS])
    expect(html).toMatch(/<head><script id="__webscoop_ajax_bridge">/)
    expect(html).toContain('Alpha Widget')
    expect(html.indexOf('__webscoop_ajax_bridge')).toBeLessThan(html.indexOf('</head>'))
  })

  it('handles documents without a <head> without breaking the doctype', () => {
    const html = injectAjaxBridge('<!doctype html><body>hi</body>', [ITEMS])
    expect(html.startsWith('<!doctype html><script id="__webscoop_ajax_bridge">')).toBe(true)
  })

  it('escapes closing script tags inside captured bodies', () => {
    const script = buildAjaxBridgeScript([
      { url: 'https://example.com/api/text', status: 200, contentType: 'text/html', body: '</script><img src=x>' }
    ])
    expect(script).not.toContain('</script>')
    expect(script).toContain('\\u003c/script>')
  })

  it('answers matching fetch() calls from the snapshot', async () => {
    const { win, fetchCalls } = runBridge(buildAjaxBridgeScript([ITEMS, STATS]))
    const res = await win.fetch('/api/items')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('application/json')
    expect(await res.json()).toEqual({ items: [{ id: 1, name: 'Alpha Widget' }] })
    expect(fetchCalls).toHaveLength(0)

    const query = await win.fetch('/api/stats?full=1')
    expect(await query.json()).toEqual({ visits: 42 })
  })

  it('matches full original URLs and ignores hashes', async () => {
    const { win } = runBridge(buildAjaxBridgeScript([ITEMS]))
    const res = await win.fetch('https://example.com/api/items#section')
    expect(await res.json()).toEqual({ items: [{ id: 1, name: 'Alpha Widget' }] })
  })

  it('passes unmatched and non-GET requests through to the original fetch', async () => {
    const { win, fetchCalls } = runBridge(buildAjaxBridgeScript([ITEMS]))
    const miss = await win.fetch('/api/unknown')
    expect(miss).toEqual({ passthrough: true })
    const post = await win.fetch('/api/items', { method: 'POST' })
    expect(post).toEqual({ passthrough: true })
    expect(fetchCalls).toHaveLength(2)
  })

  it('answers matching XMLHttpRequest GET calls and passes misses through', async () => {
    const { win } = runBridge(buildAjaxBridgeScript([STATS]))

    const xhr = new win.XMLHttpRequest()
    const loaded = new Promise<void>((resolve) => xhr.addEventListener('load', () => resolve()))
    xhr.open('GET', '/api/stats?full=1')
    xhr.send()
    await loaded
    expect(xhr.status).toBe(200)
    expect(xhr.responseText).toBe(STATS.body)
    expect(xhr.getResponseHeader('Content-Type')).toBe('application/json')
    expect(xhr.getAllResponseHeaders()).toBe('content-type: application/json\r\n')
    expect(xhr.sent).toBe(false)

    const miss = new win.XMLHttpRequest()
    miss.open('GET', '/api/unknown')
    miss.send()
    expect(miss.sent).toBe(true)
    expect(miss.getAllResponseHeaders()).toBe('x-real: 1\r\n')
  })
})

describe('requests of a page opened from disk', () => {
  it('replays URL objects and addresses relative to the original page', async () => {
    const { win, fetchCalls } = runBridge(buildAjaxBridgeScript([ITEMS], 'https://example.com/api/page'))
    for (const input of [new URL(ITEMS.url), 'items']) {
      const response = await win.fetch(input)
      expect(await response.json()).toEqual(JSON.parse(ITEMS.body))
    }
    expect(fetchCalls).toHaveLength(0)
  })
})

describe('XMLHttpRequest details', () => {
  it('answers synchronous requests before send() returns', () => {
    const { win } = runBridge(buildAjaxBridgeScript([ITEMS]))
    const xhr = new win.XMLHttpRequest()
    xhr.open('GET', '/api/items', false)
    xhr.send()
    expect(xhr.status).toBe(200)
    expect(xhr.responseText).toBe(ITEMS.body)
  })

  it('offers XML answers as a document', () => {
    const feed = { url: 'https://example.com/feed', status: 200, contentType: 'text/xml', body: '<a/>' }
    const { win } = runBridge(buildAjaxBridgeScript([feed, ITEMS]))
    win.DOMParser = class {
      parseFromString = (body: string, type: string): string => `${type} ${body}`
    }
    const load = (url: string, responseType = ''): any => {
      const xhr = new win.XMLHttpRequest()
      xhr.responseType = responseType
      xhr.open('GET', url, false)
      xhr.send()
      return xhr
    }
    expect(load('/feed').responseXML).toBe('application/xml <a/>')
    expect(load('/feed', 'document').response).toBe('application/xml <a/>')
    expect(load('/api/items').responseXML).toBeNull()
  })

  it('forgets the old answer when the object is used again', () => {
    const { win } = runBridge(buildAjaxBridgeScript([ITEMS]))
    const xhr = new win.XMLHttpRequest()
    xhr.open('GET', '/api/items', false)
    xhr.send()
    xhr.open('GET', '/api/unknown')
    xhr.send()
    expect(xhr.sent).toBe(true)
    expect(xhr.responseText).toBeUndefined()
  })

  it('cancels a pending async answer when opened again or aborted', async () => {
    const { win } = runBridge(buildAjaxBridgeScript([ITEMS]))
    const xhr = new win.XMLHttpRequest()
    xhr.open('GET', '/api/items')
    xhr.send()
    xhr.open('GET', '/api/unknown')
    xhr.send()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(xhr.sent).toBe(true)
    expect(xhr.readyState).toBeUndefined()
    expect(xhr.responseText).toBeUndefined()
    expect(xhr.status).toBeUndefined()

    const aborted = new win.XMLHttpRequest()
    const events: string[] = []
    aborted.addEventListener('load', () => events.push('load'))
    aborted.addEventListener('abort', () => events.push('abort'))
    aborted.open('GET', '/api/items')
    aborted.send()
    aborted.abort()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(aborted.aborted).toBe(true)
    expect(events).toEqual(['abort'])
    expect(aborted.readyState).toBeUndefined()
    expect(aborted.responseText).toBeUndefined()
  })

  it('returns null for a document response of JSON or other non-markup content', () => {
    const page = { url: 'https://example.com/page', status: 200, contentType: 'text/html', body: '<p>hi</p>' }
    const { win } = runBridge(buildAjaxBridgeScript([ITEMS, page]))
    win.DOMParser = class {
      parseFromString = (body: string, type: string): string => `${type} ${body}`
    }
    const load = (url: string): any => {
      const xhr = new win.XMLHttpRequest()
      xhr.responseType = 'document'
      xhr.open('GET', url, false)
      xhr.send()
      return xhr
    }
    const json = load('/api/items')
    expect(json.response).toBeNull()
    expect(json.responseXML).toBeNull()
    expect(load('/page').response).toBe('text/html <p>hi</p>')
  })
})
