import { describe, expect, it } from 'vitest'
import { normalizeUrl } from './web-url'

describe('normalizeUrl', () => {
  it.each([
    ['example.com/docs', 'https://example.com/docs'],
    ['localhost:8080', 'https://localhost:8080'],
    [' http://example.com ', 'http://example.com'],
    ['https://https://example.com/docs', 'https://example.com/docs'],
    ['https://http://example.com', 'http://example.com'],
    ['https://example.com/?to=https://other.com', 'https://example.com/?to=https://other.com']
  ])('reads %s', (typed, expected) => {
    expect(normalizeUrl(typed)).toBe(expected)
  })

  it.each(['', 'https://', 'ftp://example.com', 'https://ftp://example.com', 'file:///C:/a.html', 'a b'])(
    'rejects "%s"',
    (typed) => {
      expect(normalizeUrl(typed)).toBeNull()
    }
  )
})
