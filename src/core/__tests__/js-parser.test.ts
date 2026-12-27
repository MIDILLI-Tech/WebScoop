import { describe, expect, it } from 'vitest'
import { parseJs } from '../parser/js-parser'

describe('parseJs module specifiers', () => {
  it('discovers ES module imports/exports and dynamic imports as js resources', () => {
    const source = [
      'import { a } from "./dep.js?v=1"',
      'import "./side.js"',
      'export * from "../shared/util.js"',
      'const lazy = import("./lazy.js?cache=2")'
    ].join('\n')

    const urls = parseJs(source, 'https://example.com/modules/entry.js')
    const byUrl = new Map(urls.map((entry) => [entry.url, entry.type]))

    expect(byUrl.get('https://example.com/modules/dep.js?v=1')).toBe('js')
    expect(byUrl.get('https://example.com/modules/side.js')).toBe('js')
    expect(byUrl.get('https://example.com/shared/util.js')).toBe('js')
    expect(byUrl.get('https://example.com/modules/lazy.js?cache=2')).toBe('js')
  })

  it('ignores bare package specifiers', () => {
    const urls = parseJs('import x from "react"; import("react-dom"); import(`react-is`); import("./local.js")', 'https://example.com/app.js')
    expect(urls.some((entry) => entry.url === 'https://example.com/local.js')).toBe(true)
    expect(urls.some((entry) => entry.url.includes('react'))).toBe(false)
  })
})
