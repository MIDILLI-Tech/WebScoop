import { createReadStream } from 'node:fs'
import { mkdir, open, stat, type FileHandle } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { Readable, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGzip, gzip } from 'node:zlib'
import { promisify } from 'node:util'

const gzipAsync = promisify(gzip)

/** Software name written to the warcinfo record. */
const WARC_SOFTWARE = 'WebScoop'

const HTTP_REASONS: Record<number, string> = {
  200: 'OK',
  201: 'Created',
  202: 'Accepted',
  203: 'Non-Authoritative Information',
  204: 'No Content',
  206: 'Partial Content',
  301: 'Moved Permanently',
  302: 'Found',
  303: 'See Other',
  304: 'Not Modified',
  307: 'Temporary Redirect',
  308: 'Permanent Redirect',
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  408: 'Request Timeout',
  410: 'Gone',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout'
}

/**
 * Headers that must not be copied into the archived HTTP response:
 * - hop-by-hop headers describe the original connection, not the archive;
 * - the stored body is already decoded, so the original Content-Encoding and
 *   Content-Length no longer describe it (Content-Length is recomputed);
 * - Set-Cookie may contain session credentials and replay does not need it.
 */
const EXCLUDED_HTTP_HEADERS = new Set([
  'connection',
  'proxy-connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'content-encoding',
  'content-length',
  'content-md5',
  'set-cookie'
])

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9a-z-]+$/

export interface WarcResponseInput {
  /** Original absolute URL of the response. */
  url: string
  statusCode: number
  headers?: Record<string, string | string[] | undefined>
  body: Buffer | string
  /** Capture time; defaults to now. */
  date?: Date
  /** Fallback Content-Type when the response headers have none. */
  contentType?: string
}

export interface WarcFileResponseInput extends Omit<WarcResponseInput, 'body'> {
  /** Read the body from this file (used for streamed large downloads). */
  filePath: string
}

export interface WarcWriterOptions {
  filePath: string
  /** Append to an existing archive instead of overwriting it. */
  append?: boolean
}

const DIRECTORY_INDEX_NAMES = [
  'index.html',
  'index.htm',
  'index.xhtml',
  'index.php',
  'index.asp',
  'index.aspx'
]

const INDEX_PAGE_PATTERN = /^(.*)\/index\.(?:html?|xhtml|php|aspx?)$/i

function isHtmlContentType(contentType: string): boolean {
  const mime = contentType.split(';')[0].trim().toLowerCase()
  return mime === 'text/html' || mime === 'application/xhtml+xml'
}

/**
 * URL variants a replay player must resolve to the archived HTML response.
 * The crawl queue treats trailing slashes and directory index files as one
 * page, but WARC replay does exact URL lookups. Links that use another form
 * (for example `/index.html` instead of `/`) need a matching revisit record.
 */
export function getWarcAliasUrls(url: string): string[] {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return []
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return []

  const path = parsed.pathname
  const original = `${parsed.origin}${path}${parsed.search}`
  const stripped = path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path
  const indexMatch = INDEX_PAGE_PATTERN.exec(stripped)
  const lastSegment = stripped.slice(stripped.lastIndexOf('/') + 1)
  const extensionless = !indexMatch && lastSegment.length > 0 && !lastSegment.includes('.')

  const candidates: string[] = []
  if (indexMatch || path === '/' || (extensionless && path.endsWith('/'))) {
    const dirBase = indexMatch ? indexMatch[1] || '/' : stripped || '/'
    if (dirBase !== '/') {
      candidates.push(dirBase, `${dirBase}/`)
    }
    const prefix = dirBase === '/' ? '' : dirBase
    for (const name of DIRECTORY_INDEX_NAMES) {
      candidates.push(`${prefix}/${name}`)
    }
    if (dirBase === '/') candidates.push('/')
  } else if (extensionless) {
    candidates.push(`${path}/`)
  }

  const aliases: string[] = []
  for (const candidatePath of candidates) {
    const alias = `${parsed.origin}${candidatePath}${parsed.search}`
    if (alias !== original && !aliases.includes(alias)) aliases.push(alias)
  }
  return aliases
}

export interface WarcCloseResult {
  path: string
  /** Records in this writer session (including warcinfo and responses). */
  records: number
  /** Response records written in this writer session. */
  responses: number
  bytes: number
  /** True when this session created a new file (and wrote warcinfo). */
  created: boolean
}

/**
 * Default archive location: a sibling of the offline output folder, so the
 * mirrored folder tree is never polluted by the archive file.
 *   /downloads/site  ->  /downloads/site.warc.gz
 */
export function getWarcPath(outputDir: string): string {
  return `${outputDir.replace(/[\\/]+$/, '')}.warc.gz`
}

/** WARC-Date is UTC with second precision (W3C-DTF / ISO 8601). */
export function formatWarcDate(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

function normalizeTargetUri(url: string): string {
  try {
    return new URL(url).href
  } catch {
    // Never let an invalid URL break the record header framing.
    return String(url).replace(/[\r\n]+/g, '')
  }
}

function buildHttpResponseHead(
  input: Omit<WarcResponseInput, 'body'>,
  payloadLength: number
): { head: Buffer; contentType: string } {
  const statusCode =
    Number.isInteger(input.statusCode) && input.statusCode >= 100 && input.statusCode <= 599
      ? input.statusCode
      : 200
  const reason = HTTP_REASONS[statusCode] ?? (statusCode >= 200 && statusCode < 300 ? 'OK' : 'Status')

  // RFC 9110 §7.6.1: header fields named in Connection are hop-by-hop too.
  const connectionHeaders = new Set<string>()
  for (const [rawName, rawValue] of Object.entries(input.headers ?? {})) {
    const name = String(rawName).trim().toLowerCase()
    if (name !== 'connection' && name !== 'proxy-connection') continue
    const joined = Array.isArray(rawValue) ? rawValue.join(',') : String(rawValue ?? '')
    for (const token of joined.split(',')) {
      const tokenName = token.trim().toLowerCase()
      if (tokenName && HEADER_NAME.test(tokenName)) connectionHeaders.add(tokenName)
    }
  }

  const headers = new Map<string, string>()
  for (const [rawName, rawValue] of Object.entries(input.headers ?? {})) {
    const name = String(rawName).trim().toLowerCase()
    if (
      !HEADER_NAME.test(name) ||
      EXCLUDED_HTTP_HEADERS.has(name) ||
      connectionHeaders.has(name)
    ) {
      continue
    }
    const joined = Array.isArray(rawValue) ? rawValue.join(', ') : String(rawValue ?? '')
    const value = joined.replace(/[\r\n]+/g, ' ').trim()
    if (!value) continue
    headers.set(name, value)
  }

  if (!headers.has('content-type')) {
    const fallback = String(input.contentType ?? '').replace(/[\r\n]+/g, ' ').trim()
    headers.set('content-type', fallback || 'application/octet-stream')
  }
  // Always describe the decoded body we actually store.
  headers.set('content-length', String(payloadLength))

  const head =
    `HTTP/1.1 ${statusCode} ${reason}\r\n` +
    [...headers.entries()].map(([name, value]) => `${name}: ${value}`).join('\r\n') +
    '\r\n\r\n'

  return {
    head: Buffer.from(head, 'utf-8'),
    contentType: headers.get('content-type') ?? 'application/octet-stream'
  }
}

function buildHttpResponseBlock(input: WarcResponseInput): {
  block: Buffer
  payload: Buffer
  head: Buffer
  contentType: string
} {
  const payload = Buffer.isBuffer(input.body) ? input.body : Buffer.from(input.body ?? '', 'utf-8')
  const { head, contentType } = buildHttpResponseHead(input, payload.length)
  return { block: Buffer.concat([head, payload]), payload, head, contentType }
}

function digest(buffer: Buffer): string {
  return `sha1:${createHash('sha1').update(buffer).digest('base64')}`
}

interface WarcRecordHeaderFields {
  type: string
  date: Date
  recordId?: string
  targetUri?: string
  contentType: string
  blockLength: number
  extra?: Array<[string, string]>
}

interface ResponseRecordMeta {
  recordId: string
  date: Date
  targetUri: string
  payloadDigest: string
  httpHead: Buffer
  contentType: string
}

function newRecordId(): string {
  return `<urn:uuid:${randomUUID()}>`
}

interface WarcRecordFields extends Omit<WarcRecordHeaderFields, 'blockLength'> {
  block: Buffer
}

const WARC_RECORD_TRAILER = Buffer.from('\r\n\r\n')

function buildWarcRecordHeader(fields: WarcRecordHeaderFields): Buffer {
  const lines = ['WARC/1.1', `WARC-Type: ${fields.type}`]
  if (fields.targetUri) lines.push(`WARC-Target-URI: ${fields.targetUri}`)
  lines.push(`WARC-Date: ${formatWarcDate(fields.date)}`)
  lines.push(`WARC-Record-ID: ${fields.recordId ?? newRecordId()}`)
  lines.push(`Content-Type: ${fields.contentType}`)
  for (const [name, value] of fields.extra ?? []) {
    lines.push(`${name}: ${value}`)
  }
  lines.push(`Content-Length: ${fields.blockLength}`)
  lines.push('', '')

  return Buffer.from(lines.join('\r\n'), 'utf-8')
}

function buildWarcRecord(fields: WarcRecordFields): Buffer {
  const { block, ...headerFields } = fields
  return Buffer.concat([
    buildWarcRecordHeader({ ...headerFields, blockLength: block.length }),
    block,
    WARC_RECORD_TRAILER
  ])
}

/**
 * Minimal WARC 1.1 writer for a `.warc.gz` file.
 *
 * Each record is compressed as its own gzip member (the recommended WARC.gz
 * layout), so archive tools can seek to and replay individual responses.
 * Operations are serialized: concurrent callers can safely add records.
 */
export class WarcWriter {
  readonly filePath: string
  private readonly append: boolean
  private handle: FileHandle | null = null
  private queue: Promise<void> = Promise.resolve()
  private closePromise: Promise<WarcCloseResult> | null = null
  private closed = false
  private created = false
  private _records = 0
  private _responses = 0

  constructor(options: WarcWriterOptions) {
    this.filePath = options.filePath
    this.append = options.append === true
  }

  /** Open the file and write a warcinfo record unless appending to a non-empty archive. */
  async open(): Promise<void> {
    if (this.handle) return

    await mkdir(dirname(this.filePath), { recursive: true })

    let append = this.append
    if (append) {
      try {
        const info = await stat(this.filePath)
        append = info.isFile() && info.size > 0
      } catch {
        append = false
      }
    }

    this.handle = await open(this.filePath, append ? 'a' : 'w')
    if (!append) {
      this.created = true
      await this.writeRecord(this.buildWarcinfo(new Date()))
    }
  }

  /** Add one HTTP response record. */
  addResponse(input: WarcResponseInput): Promise<void> {
    return this.enqueue(async () => {
      const { record, meta } = this.buildResponseRecord(input)
      await this.writeRecord(record)
      await this.writeReplayAliases(meta)
      this._responses++
    })
  }

  /**
   * Add one HTTP response record whose body is streamed from disk.
   * The file is read in chunks twice (first for the SHA-1 digests, then for
   * the gzip member), so memory use stays constant regardless of file size.
   */
  addResponseFromFile(input: WarcFileResponseInput): Promise<void> {
    return this.enqueue(async () => {
      await this.writeRecordFromFile(input)
      this._responses++
    })
  }

  /** Flush and close the archive. Safe to call more than once. */
  close(): Promise<WarcCloseResult> {
    if (!this.closePromise) {
      const flush = this.enqueue(async () => {
        if (!this.handle || this.closed) return
        const handle = this.handle
        this.closed = true
        try {
          await handle.sync()
        } catch {
          // Best effort: some filesystems do not support fsync on all handles.
        }
        await handle.close()
      })

      this.closePromise = flush.then(async () => {
        let bytes = 0
        try {
          bytes = (await stat(this.filePath)).size
        } catch {
          // The file may not exist if open() failed before creating it.
        }
        return {
          path: this.filePath,
          records: this._records,
          responses: this._responses,
          bytes,
          created: this.created
        }
      })
    }
    return this.closePromise
  }

  private buildWarcinfo(date: Date): Buffer {
    const lines = [
      `software: ${WARC_SOFTWARE}`,
      'format: WARC File Format 1.1',
      `creator: ${WARC_SOFTWARE}`,
      `created: ${formatWarcDate(date)}`
    ]
    return buildWarcRecord({
      type: 'warcinfo',
      date,
      contentType: 'application/warc-fields',
      block: Buffer.from(lines.join('\r\n') + '\r\n', 'utf-8'),
      extra: [['WARC-Filename', basename(this.filePath)]]
    })
  }

  private buildResponseRecord(input: WarcResponseInput): {
    record: Buffer
    meta: ResponseRecordMeta
  } {
    const { block, payload, head, contentType } = buildHttpResponseBlock(input)
    const date = input.date ?? new Date()
    const recordId = newRecordId()
    const targetUri = normalizeTargetUri(input.url)
    const payloadDigest = digest(payload)
    const record = buildWarcRecord({
      type: 'response',
      date,
      recordId,
      targetUri,
      contentType: 'application/http; msgtype=response',
      block,
      extra: [
        ['WARC-Block-Digest', digest(block)],
        ['WARC-Payload-Digest', payloadDigest]
      ]
    })
    return {
      record,
      meta: { recordId, date, targetUri, payloadDigest, httpHead: head, contentType }
    }
  }

  /**
   * Revisit record for another URL form of the same HTML response. The
   * payload is not stored again; replay tools reuse the response body through
   * WARC-Refers-To / WARC-Payload-Digest, while this record carries the HTTP
   * header block for the alias URL.
   */
  private buildRevisitRecord(meta: ResponseRecordMeta, aliasUrl: string): Buffer {
    const block = meta.httpHead
    return buildWarcRecord({
      type: 'revisit',
      date: meta.date,
      recordId: newRecordId(),
      targetUri: normalizeTargetUri(aliasUrl),
      contentType: 'application/http; msgtype=response',
      block,
      extra: [
        ['WARC-Profile', 'http://netpreserve.org/warc/1.1/revisit/identical-payload-digest'],
        ['WARC-Refers-To', meta.recordId],
        ['WARC-Refers-To-Target-URI', meta.targetUri],
        ['WARC-Refers-To-Date', formatWarcDate(meta.date)],
        ['WARC-Block-Digest', digest(block)],
        ['WARC-Payload-Digest', meta.payloadDigest]
      ]
    })
  }

  private async writeReplayAliases(meta: ResponseRecordMeta): Promise<void> {
    if (!isHtmlContentType(meta.contentType)) return
    const aliases = getWarcAliasUrls(meta.targetUri)
    for (const alias of aliases) {
      await this.writeRecord(this.buildRevisitRecord(meta, alias))
    }
  }

  private async writeRecord(record: Buffer): Promise<void> {
    if (!this.handle || this.closed) {
      throw new Error('WARC writer is not open')
    }
    // One gzip member per WARC record. The WARC Content-Length stays the
    // uncompressed block length; the gzip member contains the whole record.
    const compressed = await gzipAsync(record)
    await this.writeAll(this.handle, compressed)
    this._records++
  }

  /** Build and stream a response record whose body lives in a file. */
  private async writeRecordFromFile(input: WarcFileResponseInput): Promise<void> {
    if (!this.handle || this.closed) {
      throw new Error('WARC writer is not open')
    }
    const handle = this.handle
    const info = await stat(input.filePath)
    if (!info.isFile()) {
      throw new Error('WARC response body path is not a file')
    }
    const bodyLength = info.size
    const { head: httpHead, contentType: httpContentType } = buildHttpResponseHead(
      input,
      bodyLength
    )

    // Pass 1: compute both digests without holding the payload in memory.
    const payloadHash = createHash('sha1')
    const blockHash = createHash('sha1').update(httpHead)
    let bytesRead = 0
    for await (const chunk of createReadStream(input.filePath)) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      bytesRead += buffer.length
      payloadHash.update(buffer)
      blockHash.update(buffer)
    }
    if (bytesRead !== bodyLength) {
      throw new Error('WARC response body changed while being read')
    }
    const payloadDigest = `sha1:${payloadHash.digest('base64')}`
    const blockDigest = `sha1:${blockHash.digest('base64')}`
    const date = input.date ?? new Date()
    const recordId = newRecordId()
    const targetUri = normalizeTargetUri(input.url)

    const warcHead = buildWarcRecordHeader({
      type: 'response',
      date,
      recordId,
      targetUri,
      contentType: 'application/http; msgtype=response',
      blockLength: httpHead.length + bodyLength,
      extra: [
        ['WARC-Block-Digest', blockDigest],
        ['WARC-Payload-Digest', payloadDigest]
      ]
    })
    const prefix = Buffer.concat([warcHead, httpHead])

    // Pass 2: stream header + body + trailer through one gzip member.
    const source = Readable.from(
      (async function* () {
        yield prefix
        yield* createReadStream(input.filePath)
        yield WARC_RECORD_TRAILER
      })(),
      { objectMode: false }
    )
    const sink = new Writable({
      write: (chunk: Buffer, _encoding, callback) => {
        this.writeAll(handle, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)).then(
          () => callback(),
          (err) => callback(err instanceof Error ? err : new Error(String(err)))
        )
      }
    })
    await pipeline(source, createGzip(), sink)
    this._records++
    await this.writeReplayAliases({
      recordId,
      date,
      targetUri,
      payloadDigest,
      httpHead,
      contentType: httpContentType
    })
  }

  /** Write a buffer fully to the archive handle. */
  private async writeAll(handle: FileHandle, buffer: Buffer): Promise<void> {
    let offset = 0
    while (offset < buffer.length) {
      const { bytesWritten } = await handle.write(
        buffer,
        offset,
        buffer.length - offset
      )
      if (bytesWritten <= 0) throw new Error('Failed to write WARC record')
      offset += bytesWritten
    }
  }

  /** Run tasks strictly one after another; a failed task does not block later ones. */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task)
    this.queue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }
}
