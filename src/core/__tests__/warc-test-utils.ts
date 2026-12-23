import { readFileSync } from 'node:fs'
import { inflateRawSync } from 'node:zlib'

export interface ParsedWarcRecord {
  headers: Record<string, string>
  block: Buffer
}

export interface ParsedHttpResponse {
  statusLine: string
  statusCode: number
  headers: Record<string, string>
  body: Buffer
}

/**
 * Split a `.warc.gz` buffer into its gzip members by walking the gzip
 * container format (header + raw deflate stream + CRC/ISIZE trailer).
 */
export function decompressGzipMembers(raw: Buffer): Buffer[] {
  const members: Buffer[] = []
  let offset = 0

  while (offset < raw.length) {
    if (raw[offset] !== 0x1f || raw[offset + 1] !== 0x8b) {
      throw new Error(`Not a gzip member at offset ${offset}`)
    }
    if (raw[offset + 2] !== 0x08) {
      throw new Error('Unsupported gzip compression method')
    }
    const flags = raw[offset + 3]
    let headerLength = 10

    if (flags & 0x04) {
      const extraLength = raw.readUInt16LE(offset + headerLength)
      headerLength += 2 + extraLength
    }
    if (flags & 0x08) {
      while (raw[offset + headerLength] !== 0) headerLength++
      headerLength++
    }
    if (flags & 0x10) {
      while (raw[offset + headerLength] !== 0) headerLength++
      headerLength++
    }
    if (flags & 0x02) headerLength += 2

    const dataStart = offset + headerLength
    const inflated = inflateRawSync(raw.subarray(dataStart), { info: true }) as unknown as {
      buffer: Buffer
      engine: { bytesWritten: number }
    }
    members.push(inflated.buffer)
    offset = dataStart + inflated.engine.bytesWritten + 8 // CRC32 + ISIZE
  }

  return members
}

/** Parse one decompressed WARC record (header + block + trailing CRLF CRLF). */
export function parseWarcRecord(record: Buffer): ParsedWarcRecord {
  const headerEnd = record.indexOf('\r\n\r\n')
  if (headerEnd < 0) throw new Error('WARC header terminator not found')

  const lines = record.subarray(0, headerEnd).toString('utf-8').split('\r\n')
  if (lines[0] !== 'WARC/1.1') throw new Error(`Unexpected WARC version: ${lines[0]}`)

  const headers: Record<string, string> = {}
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(':')
    if (colon <= 0) throw new Error(`Malformed WARC header line: ${line}`)
    headers[line.slice(0, colon).trim()] = line.slice(colon + 1).trim()
  }

  const contentLength = Number(headers['Content-Length'])
  if (!Number.isInteger(contentLength) || contentLength < 0) {
    throw new Error(`Invalid Content-Length: ${headers['Content-Length']}`)
  }

  const blockStart = headerEnd + 4
  const block = record.subarray(blockStart, blockStart + contentLength)
  const trailer = record.subarray(blockStart + contentLength).toString('latin1')
  if (trailer !== '\r\n\r\n') {
    throw new Error(`Record does not end with CRLF CRLF (got ${JSON.stringify(trailer)})`)
  }

  return { headers, block }
}

export function readWarcFile(filePath: string): {
  raw: Buffer
  members: Buffer[]
  records: ParsedWarcRecord[]
} {
  const raw = readFileSync(filePath)
  const members = decompressGzipMembers(raw)
  return { raw, members, records: members.map(parseWarcRecord) }
}

/** Parse an `application/http` response block into status, headers and body. */
export function parseHttpResponse(block: Buffer): ParsedHttpResponse {
  const headerEnd = block.indexOf('\r\n\r\n')
  if (headerEnd < 0) throw new Error('HTTP header terminator not found')
  const lines = block.subarray(0, headerEnd).toString('utf-8').split('\r\n')
  const statusMatch = /^HTTP\/1\.1 (\d{3}) (.*)$/.exec(lines[0])
  if (!statusMatch) throw new Error(`Malformed status line: ${lines[0]}`)

  const headers: Record<string, string> = {}
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim()
  }

  return {
    statusLine: lines[0],
    statusCode: Number(statusMatch[1]),
    headers,
    body: block.subarray(headerEnd + 4)
  }
}
