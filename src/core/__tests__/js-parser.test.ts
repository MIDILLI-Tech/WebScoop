import { describe, expect, it } from 'vitest'
import { findImports, parseJs } from '../parser/js-parser'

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

describe('findImports', () => {
  it('reads imports from code and skips comments, strings, templates and regexes', () => {
    const source = [
      '// import x from "./fake-comment.js"',
      '/* export * from "./fake-block.js" */',
      'const text = "import(\\"./fake-string.js\\")"',
      'const tpl = `import("./fake-template.js") ${1 + 2}`',
      'const re = /import\\(\\"\\.\\/fake-regex\\.js\\"\\)/',
      'import a from "./static.js"',
      'import "./side.js"',
      'export * as ns from "./star.js"',
      'export { x as y } from "./named.js"',
      'await import("./lazy.js")',
      'return import("./returned.js")'
    ].join('\n')
    expect(findImports(source)).toEqual([
      './static.js',
      './side.js',
      './star.js',
      './named.js',
      './lazy.js',
      './returned.js'
    ])
  })

  it('ignores method calls and reads bindings named from', () => {
    const source =
      'obj.import("./method.js"); ' +
      'import { from as value } from "./names.js"; ' +
      'import from from "./default.js"'
    expect(findImports(source)).toEqual(['./names.js', './default.js'])
  })
})

describe('findImports in minified code', () => {
  it('tells a regex with a quote from a division', () => {
    const rest = 'import{x}from"./x.js";export*from"./y.js"'
    for (const start of [
      'if(a)/"/.test(b)&&c();',
      'function f(){}/"/.test(b);',
      'const r=(a+b)/2,s=c[0]/2,t={a:1}/2;',
      'let i=0;i++/2;"a/b";',
      'for(;;){}/[/"]/.exec(s);'
    ]) {
      expect(findImports(start + rest), start).toEqual(['./x.js', './y.js'])
    }
  })

  it('reads imports with text names', () => {
    expect(findImports('import {"a-b" as c, d} from "./s.js"')).toEqual(['./s.js'])
  })
})
