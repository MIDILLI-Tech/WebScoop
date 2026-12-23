import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  WarcWriter,
  formatWarcDate,
  getWarcAliasUrls,
  getWarcPath,
  type WarcResponseInput
} from '../warc-writer'
import {
  decompressGzipMembers,
  parseHttpResponse,
  readWarcFile
} from './warc-test-utils'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'webscoop-warc-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function sha1(buffer: Buffer): string {
  return `sha1:${createHash('sha1').update(buffer).digest('base64')}`
}

const sampleResponse = (overrides: Partial<WarcResponseInput> = {}): WarcResponseInput => ({
  url: 'https://example.com/page.html',
  statusCode: 200,
  headers: {
    'Content-Type': 'text/html; charset=utf-8',
    ETag: '"abc123"',
    'Last-Modified': 'Mon, 01 Jan 2024 00:00:00 GMT',
    'Cache-Control': 'max-age=60'
  },
  body: Buffer.from(`<html><body>${'Hello WARC! '.repeat(400)}</body></html>`),
  date: new Date('2026-12-23T10:11:12.345Z'),
  ...overrides
})

describe('WARC path and date helpers', () => {
  it('puts the archive next to the output folder', () => {
    expect(getWarcPath('/downloads/midilli.tech')).toBe('/downloads/midilli.tech.warc.gz')
    expect(getWarcPath('/downloads/midilli.tech/')).toBe('/downloads/midilli.tech.warc.gz')
    expect(getWarcPath('D:\\mirrors\\example\\')).toBe('D:\\mirrors\\example.warc.gz')
  })

  it('formats WARC-Date in UTC with second precision', () => {
    expect(formatWarcDate(new Date('2026-12-23T10:11:12.345Z'))).toBe('2026-12-23T10:11:12Z')
  })
})

describe('getWarcAliasUrls', () => {
  it('covers the URL forms that the crawl queue treats as the same page', () => {
    expect(getWarcAliasUrls('https://example.com/')).toEqual([
      'https://example.com/index.html',
      'https://example.com/index.htm',
      'https://example.com/index.xhtml',
      'https://example.com/index.php',
      'https://example.com/index.asp',
      'https://example.com/index.aspx'
    ])
    expect(getWarcAliasUrls('https://example.com/docs/')).toEqual([
      'https://example.com/docs',
      'https://example.com/docs/index.html',
      'https://example.com/docs/index.htm',
      'https://example.com/docs/index.xhtml',
      'https://example.com/docs/index.php',
      'https://example.com/docs/index.asp',
      'https://example.com/docs/index.aspx'
    ])
    expect(getWarcAliasUrls('https://example.com/docs/index.html')).toEqual([
      'https://example.com/docs',
      'https://example.com/docs/',
      'https://example.com/docs/index.htm',
      'https://example.com/docs/index.xhtml',
      'https://example.com/docs/index.php',
      'https://example.com/docs/index.asp',
      'https://example.com/docs/index.aspx'
    ])
    expect(getWarcAliasUrls('https://Example.com/docs/index.php?x=1#section')).toEqual([
      'https://example.com/docs?x=1',
      'https://example.com/docs/?x=1',
      'https://example.com/docs/index.html?x=1',
      'https://example.com/docs/index.htm?x=1',
      'https://example.com/docs/index.xhtml?x=1',
      'https://example.com/docs/index.asp?x=1',
      'https://example.com/docs/index.aspx?x=1'
    ])
  })

  it('adds a trailing-slash alias for extensionless pages and none for plain files', () => {
    expect(getWarcAliasUrls('https://example.com/about')).toEqual(['https://example.com/about/'])
    expect(getWarcAliasUrls('https://example.com/about.html')).toEqual([])
    expect(getWarcAliasUrls('https://example.com/style.css')).toEqual([])
    expect(getWarcAliasUrls('not a url')).toEqual([])
    expect(getWarcAliasUrls('ftp://example.com/files/')).toEqual([])
  })
})

describe('WarcWriter', () => {
  it('writes a warcinfo record and one gzip member per WARC record', async () => {
    const filePath = join(dir, 'site.warc.gz')
    const writer = new WarcWriter({ filePath })
    await writer.open()

    const first = sampleResponse()
    const second = sampleResponse({
      url: 'https://example.com/style.css',
      headers: { 'content-type': 'text/css' },
      body: Buffer.from('body { color: red; }')
    })
    await writer.addResponse(first)
    await writer.addResponse(second)
    const result = await writer.close()

    expect(result).toMatchObject({
      path: filePath,
      records: 3,
      responses: 2,
      created: true
    })
    expect(result.bytes).toBeGreaterThan(0)
    expect(result.bytes).toBe(readFileSync(filePath).length)

    const { raw, members, records } = readWarcFile(filePath)
    // record-at-a-time gzip: 3 WARC records -> 3 standalone gzip members
    expect(members).toHaveLength(3)
    expect(raw[0]).toBe(0x1f)
    expect(raw[1]).toBe(0x8b)
    expect(decompressGzipMembers(raw).map((m) => m.toString('utf-8'))).toEqual(
      members.map((m) => m.toString('utf-8'))
    )

    const info = records[0]
    expect(info.headers['WARC-Type']).toBe('warcinfo')
    expect(info.headers['Content-Type']).toBe('application/warc-fields')
    expect(info.headers['WARC-Record-ID']).toMatch(/^<urn:uuid:[0-9a-f-]{36}>$/)
    expect(info.headers['WARC-Filename']).toBe('site.warc.gz')
    const infoFields = info.block.toString('utf-8')
    expect(infoFields).toContain('software: WebScoop')
    expect(infoFields).toContain('format: WARC File Format 1.1')

    const page = records[1]
    expect(page.headers['WARC-Type']).toBe('response')
    expect(page.headers['WARC-Target-URI']).toBe('https://example.com/page.html')
    expect(page.headers['WARC-Date']).toBe('2026-12-23T10:11:12Z')
    expect(page.headers['Content-Type']).toBe('application/http; msgtype=response')
    expect(Number(page.headers['Content-Length'])).toBe(page.block.length)
    expect(page.headers['WARC-Block-Digest']).toBe(sha1(page.block))
    expect(page.headers['WARC-Payload-Digest']).toBe(sha1(Buffer.from(first.body)))

    const http = parseHttpResponse(page.block)
    expect(http.statusLine).toBe('HTTP/1.1 200 OK')
    expect(http.headers['content-type']).toBe('text/html; charset=utf-8')
    expect(http.headers['content-length']).toBe(String(first.body.length))
    expect(http.headers.etag).toBe('"abc123"')
    expect(http.headers['last-modified']).toBe('Mon, 01 Jan 2024 00:00:00 GMT')
    expect(http.headers['cache-control']).toBe('max-age=60')
    expect(http.body.equals(Buffer.from(first.body))).toBe(true)

    const css = parseHttpResponse(records[2].block)
    expect(css.headers['content-type']).toBe('text/css')
    expect(css.body.toString('utf-8')).toBe('body { color: red; }')
  })

  it('writes revisit alias records for the other URL forms of an HTML page', async () => {
    const filePath = join(dir, 'alias.warc.gz')
    const writer = new WarcWriter({ filePath })
    await writer.open()
    const input = sampleResponse({ url: 'https://example.com/docs/index.html' })
    await writer.addResponse(input)
    const result = await writer.close()

    expect(result.responses).toBe(1)
    const { members, records } = readWarcFile(filePath)
    const original = records.find((r) => r.headers['WARC-Type'] === 'response')!
    const revisits = records.filter((r) => r.headers['WARC-Type'] === 'revisit')
    expect(original.headers['WARC-Target-URI']).toBe('https://example.com/docs/index.html')
    expect(revisits.map((r) => r.headers['WARC-Target-URI'])).toEqual([
      'https://example.com/docs',
      'https://example.com/docs/',
      'https://example.com/docs/index.htm',
      'https://example.com/docs/index.xhtml',
      'https://example.com/docs/index.php',
      'https://example.com/docs/index.asp',
      'https://example.com/docs/index.aspx'
    ])
    // One gzip member per record, including the revisit aliases.
    expect(members).toHaveLength(2 + revisits.length)
    expect(records).toHaveLength(2 + revisits.length)

    const originalHttp = parseHttpResponse(original.block)
    for (const revisit of revisits) {
      expect(revisit.headers['WARC-Profile']).toBe(
        'http://netpreserve.org/warc/1.1/revisit/identical-payload-digest'
      )
      expect(revisit.headers['WARC-Refers-To']).toBe(original.headers['WARC-Record-ID'])
      expect(revisit.headers['WARC-Refers-To-Target-URI']).toBe(
        'https://example.com/docs/index.html'
      )
      expect(revisit.headers['WARC-Refers-To-Date']).toBe(original.headers['WARC-Date'])
      expect(revisit.headers['WARC-Date']).toBe(original.headers['WARC-Date'])
      expect(revisit.headers['WARC-Payload-Digest']).toBe(original.headers['WARC-Payload-Digest'])
      expect(revisit.headers['WARC-Payload-Digest']).toBe(sha1(Buffer.from(input.body)))
      expect(revisit.headers['Content-Type']).toBe('application/http; msgtype=response')
      expect(revisit.headers['WARC-Block-Digest']).toBe(sha1(revisit.block))
      expect(Number(revisit.headers['Content-Length'])).toBe(revisit.block.length)

      // The revisit block is the HTTP head only; the original Content-Length
      // still describes the payload that replay tools fetch from the response.
      const http = parseHttpResponse(revisit.block)
      expect(http.statusLine).toBe('HTTP/1.1 200 OK')
      expect(http.headers['content-type']).toBe(originalHttp.headers['content-type'])
      expect(http.headers['content-length']).toBe(String(input.body.length))
      expect(http.body.length).toBe(0)
    }
  })

  it('does not add alias records for non-HTML responses', async () => {
    const filePath = join(dir, 'no-alias.warc.gz')
    const writer = new WarcWriter({ filePath })
    await writer.open()
    await writer.addResponse({
      url: 'https://example.com/api/items',
      statusCode: 200,
      headers: { 'content-type': 'application/json' },
      body: '{"ok":true}'
    })
    await writer.addResponse(sampleResponse({ url: 'https://example.com/app.css', headers: { 'content-type': 'text/css' }, body: 'body{}' }))
    const result = await writer.close()

    expect(result.responses).toBe(2)
    const { records } = readWarcFile(filePath)
    expect(records.some((r) => r.headers['WARC-Type'] === 'revisit')).toBe(false)
  })

  it('adds revisit aliases for streamed HTML files without copying the body', async () => {
    const body = Buffer.from('<!doctype html><html><body>docs</body></html>')
    const bodyPath = join(dir, 'docs.html')
    writeFileSync(bodyPath, body)
    const filePath = join(dir, 'streamed-alias.warc.gz')
    const writer = new WarcWriter({ filePath })
    await writer.open()
    await writer.addResponseFromFile({
      url: 'https://example.com/docs/',
      statusCode: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
      filePath: bodyPath
    })
    const result = await writer.close()

    expect(result.responses).toBe(1)
    const { records } = readWarcFile(filePath)
    const original = records.find((r) => r.headers['WARC-Type'] === 'response')!
    const revisits = records.filter((r) => r.headers['WARC-Type'] === 'revisit')
    expect(revisits).toHaveLength(7)
    expect(revisits.map((r) => r.headers['WARC-Target-URI'])).toContain('https://example.com/docs')
    const originalHttp = parseHttpResponse(original.block)
    expect(originalHttp.body.equals(body)).toBe(true)
    for (const revisit of revisits) {
      expect(revisit.headers['WARC-Payload-Digest']).toBe(sha1(body))
      expect(revisit.headers['WARC-Refers-To']).toBe(original.headers['WARC-Record-ID'])
      const http = parseHttpResponse(revisit.block)
      expect(http.headers['content-length']).toBe(String(body.length))
      expect(http.body.length).toBe(0)
    }
  })

  it('drops connection, encoding, length and cookie headers and rebuilds Content-Length', async () => {
    const body = Buffer.from('decoded response body')
    const writer = new WarcWriter({ filePath: join(dir, 'headers.warc.gz') })
    await writer.open()
    await writer.addResponse({
      ...sampleResponse({ body }),
      headers: {
        'Content-Type': 'text/plain',
        'Content-Encoding': 'gzip',
        'Content-Length': '9999',
        'Transfer-Encoding': 'chunked',
        Connection: 'keep-alive, X-Hop-Only',
        'Proxy-Connection': 'keep-alive',
        'Keep-Alive': 'timeout=5',
        'X-Hop-Only': 'hop-by-hop extension',
        'Set-Cookie': 'sid=secret-token; Path=/; HttpOnly',
        'X-Extra': 'kept',
        'X-Long': 'line one\r\nInjected: bad',
        'Bad Header': 'skipped',
        'X-Empty': ''
      }
    })
    await writer.close()

    const { records } = readWarcFile(join(dir, 'headers.warc.gz'))
    const http = parseHttpResponse(records[1].block)
    expect(http.headers['content-type']).toBe('text/plain')
    expect(http.headers['content-length']).toBe(String(body.length))
    expect(http.headers['x-extra']).toBe('kept')
    expect(http.headers['x-long']).toBe('line one Injected: bad')
    expect(http.headers['content-encoding']).toBeUndefined()
    expect(http.headers['transfer-encoding']).toBeUndefined()
    expect(http.headers.connection).toBeUndefined()
    expect(http.headers['proxy-connection']).toBeUndefined()
    expect(http.headers['keep-alive']).toBeUndefined()
    expect(http.headers['x-hop-only']).toBeUndefined()
    expect(http.headers['set-cookie']).toBeUndefined()
    expect(http.headers['bad header']).toBeUndefined()
    expect(http.headers['x-empty']).toBeUndefined()
    expect(http.body.equals(body)).toBe(true)
  })

  it('handles string bodies, header arrays, fallbacks and non-200 statuses', async () => {
    const filePath = join(dir, 'variants.warc.gz')
    const writer = new WarcWriter({ filePath })
    await writer.open()
    await writer.addResponse({
      url: 'https://example.com/missing',
      statusCode: 404,
      headers: { 'Set-Cookie': ['a=1', 'b=2'], 'X-Multi': ['one', 'two'] },
      body: 'not found'
    })
    await writer.addResponse({
      url: 'https://example.com/fallback',
      statusCode: 42,
      headers: {},
      body: Buffer.alloc(0),
      contentType: 'application/json'
    })
    await writer.close()

    const { records } = readWarcFile(filePath)
    const missing = parseHttpResponse(records[1].block)
    expect(missing.statusLine).toBe('HTTP/1.1 404 Not Found')
    expect(missing.headers['content-type']).toBe('application/octet-stream')
    expect(missing.headers['x-multi']).toBe('one, two')
    expect(Buffer.from(missing.body).toString('utf-8')).toBe('not found')

    const fallback = parseHttpResponse(records[2].block)
    expect(fallback.statusLine).toBe('HTTP/1.1 200 OK')
    expect(fallback.headers['content-type']).toBe('application/json')
    expect(fallback.headers['content-length']).toBe('0')
  })

  it('normalizes URLs and strips line breaks from the target URI', async () => {
    const filePath = join(dir, 'uri.warc.gz')
    const writer = new WarcWriter({ filePath })
    await writer.open()
    await writer.addResponse({ ...sampleResponse(), url: 'https://Example.com/a b?x=1#frag' })
    await writer.close()
    const { records } = readWarcFile(filePath)
    expect(records[1].headers['WARC-Target-URI']).toBe('https://example.com/a%20b?x=1#frag')
  })

  it('appends without adding another warcinfo record', async () => {
    const filePath = join(dir, 'append.warc.gz')

    const first = new WarcWriter({ filePath })
    await first.open()
    await first.addResponse(sampleResponse({ url: 'https://example.com/one.html' }))
    await first.close()

    const second = new WarcWriter({ filePath, append: true })
    await second.open()
    await second.addResponse(sampleResponse({ url: 'https://example.com/two.html' }))
    const result = await second.close()

    expect(result.created).toBe(false)
    expect(result.records).toBe(1)
    expect(result.responses).toBe(1)

    const { records } = readWarcFile(filePath)
    expect(records).toHaveLength(3)
    expect(records.filter((r) => r.headers['WARC-Type'] === 'warcinfo')).toHaveLength(1)
    expect(records.map((r) => r.headers['WARC-Target-URI'])).toEqual([
      undefined,
      'https://example.com/one.html',
      'https://example.com/two.html'
    ])

    // Append to a missing file behaves like a fresh archive.
    const freshPath = join(dir, 'append-missing.warc.gz')
    const third = new WarcWriter({ filePath: freshPath, append: true })
    await third.open()
    await third.addResponse(sampleResponse())
    const freshResult = await third.close()
    expect(freshResult.created).toBe(true)
    expect(readWarcFile(freshPath).records).toHaveLength(2)
  })

  it('serializes concurrent addResponse calls without corrupting records', async () => {
    const filePath = join(dir, 'concurrent.warc.gz')
    const writer = new WarcWriter({ filePath })
    await writer.open()

    await Promise.all(
      Array.from({ length: 25 }, (_, i) =>
        writer.addResponse(
          sampleResponse({
            url: `https://example.com/item/${i}`,
            headers: { 'content-type': 'text/plain' },
            body: `payload-${i}-`.repeat(20)
          })
        )
      )
    )
    const result = await writer.close()

    expect(result.responses).toBe(25)
    const { records } = readWarcFile(filePath)
    expect(records).toHaveLength(26)
    for (let i = 0; i < 25; i++) {
      const http = parseHttpResponse(records[i + 1].block)
      expect(records[i + 1].headers['WARC-Target-URI']).toBe(`https://example.com/item/${i}`)
      expect(http.body.toString('utf-8')).toBe(`payload-${i}-`.repeat(20))
    }
  })

  it('adds a response whose body is read from a file', async () => {
    const bodyPath = join(dir, 'asset.bin')
    const body = Buffer.from(Array.from({ length: 512 }, (_, i) => i % 256))
    writeFileSync(bodyPath, body)

    const filePath = join(dir, 'from-file.warc.gz')
    const writer = new WarcWriter({ filePath })
    await writer.open()
    await writer.addResponseFromFile({
      url: 'https://example.com/asset.bin',
      statusCode: 200,
      headers: { 'content-type': 'application/octet-stream' },
      filePath: bodyPath
    })
    const result = await writer.close()

    expect(result.responses).toBe(1)
    const { members, records } = readWarcFile(filePath)
    // Streaming still writes one gzip member per WARC record.
    expect(members).toHaveLength(2)
    const http = parseHttpResponse(records[1].block)
    expect(http.headers['content-type']).toBe('application/octet-stream')
    expect(http.headers['content-length']).toBe(String(body.length))
    expect(http.body.equals(body)).toBe(true)
    expect(records[1].headers['Content-Length']).toBe(String(records[1].block.length))
    expect(records[1].headers['WARC-Block-Digest']).toBe(sha1(records[1].block))
    expect(records[1].headers['WARC-Payload-Digest']).toBe(sha1(body))
  })

  it('streams large file-backed bodies in record order', async () => {
    // Bigger than any stream chunk, with non-repeating bytes so gzip has to
    // process the whole payload.
    const body = Buffer.alloc(4 * 1024 * 1024)
    for (let i = 0; i < body.length; i++) body[i] = (i * 31 + (i >> 8)) & 0xff
    const bodyPath = join(dir, 'large.bin')
    writeFileSync(bodyPath, body)

    const filePath = join(dir, 'large-stream.warc.gz')
    const writer = new WarcWriter({ filePath })
    await writer.open()
    await Promise.all([
      writer.addResponse(sampleResponse({ url: 'https://example.com/before.html', body: 'before' })),
      writer.addResponseFromFile({
        url: 'https://example.com/large.bin',
        statusCode: 200,
        headers: { 'content-type': 'application/octet-stream' },
        filePath: bodyPath
      }),
      writer.addResponse(sampleResponse({ url: 'https://example.com/after.html', body: 'after' }))
    ])
    const result = await writer.close()

    expect(result.responses).toBe(3)
    const { members, records } = readWarcFile(filePath)
    expect(members).toHaveLength(4)
    expect(records.map((r) => r.headers['WARC-Target-URI'])).toEqual([
      undefined,
      'https://example.com/before.html',
      'https://example.com/large.bin',
      'https://example.com/after.html'
    ])
    const large = records[2]
    expect(Number(large.headers['Content-Length'])).toBe(large.block.length)
    expect(large.headers['WARC-Block-Digest']).toBe(sha1(large.block))
    expect(large.headers['WARC-Payload-Digest']).toBe(sha1(body))
    const http = parseHttpResponse(large.block)
    expect(http.headers['content-type']).toBe('application/octet-stream')
    expect(http.headers['content-length']).toBe(String(body.length))
    expect(http.body.equals(body)).toBe(true)
    expect(parseHttpResponse(records[3].block).body.toString('utf-8')).toBe('after')
  })

  it('rejects a missing file-backed body without writing or blocking later records', async () => {
    const filePath = join(dir, 'missing-body.warc.gz')
    const writer = new WarcWriter({ filePath })
    await writer.open()
    await expect(
      writer.addResponseFromFile({
        url: 'https://example.com/missing.bin',
        statusCode: 200,
        headers: { 'content-type': 'application/octet-stream' },
        filePath: join(dir, 'does-not-exist.bin')
      })
    ).rejects.toThrow()
    await writer.addResponse(sampleResponse({ url: 'https://example.com/after-error.html', body: 'ok' }))
    const result = await writer.close()

    expect(result.responses).toBe(1)
    const { members, records } = readWarcFile(filePath)
    expect(members).toHaveLength(2)
    expect(records).toHaveLength(2)
    expect(records[1].headers['WARC-Target-URI']).toBe('https://example.com/after-error.html')
  })

  it('close is idempotent and the writer rejects records after close or before open', async () => {
    const filePath = join(dir, 'lifecycle.warc.gz')
    const writer = new WarcWriter({ filePath })

    await expect(writer.addResponse(sampleResponse())).rejects.toThrow(/not open/i)

    await writer.open()
    await writer.addResponse(sampleResponse())
    const firstClose = await writer.close()
    const secondClose = await writer.close()
    expect(secondClose).toEqual(firstClose)
    await expect(writer.addResponse(sampleResponse())).rejects.toThrow(/not open/i)
  })

  it('rejects when the archive path cannot be opened', async () => {
    // `dir` is an existing directory, so opening it as a file must fail.
    const writer = new WarcWriter({ filePath: dir })
    await expect(writer.open()).rejects.toThrow()
  })
})
