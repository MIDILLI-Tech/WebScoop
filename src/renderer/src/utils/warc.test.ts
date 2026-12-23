import { describe, expect, it } from 'vitest'
import { formatBytes, warcStatusLabel } from './warc'

const t = (key: string): string => key

describe('warc utils', () => {
  it('formats byte sizes', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1024)).toBe('1.0 KB')
    expect(formatBytes(8.9 * 1024 * 1024)).toBe('8.9 MB')
  })

  it('labels WARC outcomes', () => {
    expect(warcStatusLabel(null, t)).toBe('warc.warcPath')
    expect(warcStatusLabel({ status: 'saved', path: 'p', responses: 3, bytes: 1 }, t)).toBe('warc.warcSaved')
    expect(warcStatusLabel({ status: 'empty', path: 'p', responses: 0, bytes: 0 }, t)).toBe('warc.warcEmpty')
    expect(warcStatusLabel({ status: 'failed', path: 'p', responses: 5, bytes: 1 }, t)).toBe('warc.warcIncomplete')
    expect(warcStatusLabel({ status: 'failed', path: 'p', responses: 0, bytes: 0 }, t)).toBe('warc.warcFailed')
  })
})
