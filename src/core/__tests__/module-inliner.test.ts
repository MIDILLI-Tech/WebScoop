import { describe, expect, it } from 'vitest'
import {
  buildInlineModuleCode,
  inlineHtmlModuleScripts,
  rewriteImportMetaAssetUrls,
  rewriteImportMetaUrl,
  rewriteModuleImports,
  type LocalModule
} from '../module-inliner'

function dataUrl(code: string): string {
  return `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`
}

describe('rewriteModuleImports', () => {
  it('rewrites static, re-export and literal dynamic imports', () => {
    const code = [
      'import { a } from "./a.js"',
      "import * as ns from './ns.js'",
      'import "./side.js"',
      'export { b } from "./b.js"',
      'export * from "./star.js"',
      'const lazy = import("./lazy.js")'
    ].join('\n')

    const out = rewriteModuleImports(code, (spec) => `X:${spec}`)

    expect(out).toContain('from "X:./a.js"')
    expect(out).toContain("from 'X:./ns.js'")
    expect(out).toContain('import "X:./side.js"')
    expect(out).toContain('from "X:./b.js"')
    expect(out).toContain('from "X:./star.js"')
    expect(out).toContain('import("X:./lazy.js")')
  })

  it('handles minified import forms and leaves import.meta alone', () => {
    const code =
      'import{a as b}from"./vendor.js";export*from"./x.js";const u=import.meta.url;import("./c.js")'
    const out = rewriteModuleImports(code, (spec) => `X:${spec}`)
    expect(out).toContain('import{a as b}from"X:./vendor.js"')
    expect(out).toContain('export*from"X:./x.js"')
    expect(out).toContain('import.meta.url')
    expect(out).toContain('import("X:./c.js")')
  })

  it('keeps specifiers when the resolver returns null', () => {
    const code = 'import x from "react"; import("./missing.js")'
    expect(rewriteModuleImports(code, () => null)).toBe(code)
  })

  it('rewrites substitution-free backtick dynamic imports and passes the import kind', () => {
    const code =
      'const a = import(`./a.js`); const b = import(`./x${name}.js`); import("./c.js")'
    const seen: Array<[string, string]> = []
    const out = rewriteModuleImports(code, (specifier, kind) => {
      seen.push([specifier, kind])
      return `X:${specifier}`
    })
    expect(out).toContain('import(`X:./a.js`)')
    expect(out).toContain('import(`./x${name}.js`)')
    expect(out).toContain('import("X:./c.js")')
    expect(seen).toContainEqual(['./a.js', 'dynamic'])
    expect(seen).toContainEqual(['./c.js', 'dynamic'])
  })
})

describe('rewriteImportMetaUrl', () => {
  const expr = 'new URL("mods/m.js", document.URL).href'

  it('replaces import.meta.url in expressions', () => {
    const code = 'const a = new URL("./asset.svg", import.meta.url); const b = import.meta.url'
    const out = rewriteImportMetaUrl(code, expr)
    expect(out).toContain('const a = new URL("./asset.svg", (' + expr + '))')
    expect(out).toContain('const b = (' + expr + ')')
    expect(out).not.toContain('import.meta.url')
  })

  it('leaves strings, comments, regex literals and template text alone', () => {
    const code = [
      'const a = "import.meta.url"',
      "const b = 'import.meta.url'",
      '// import.meta.url',
      '/* import.meta.url */',
      'const r = /import\\.meta\\.url/g',
      'const t = `import.meta.url ${import.meta.url}`',
      'const d = 10 / 2 / 5'
    ].join('\n')
    const out = rewriteImportMetaUrl(code, expr)
    expect(out).toContain('const a = "import.meta.url"')
    expect(out).toContain("const b = 'import.meta.url'")
    expect(out).toContain('// import.meta.url')
    expect(out).toContain('/* import.meta.url */')
    expect(out).toContain('const r = /import\\.meta\\.url/g')
    expect(out).toContain('const t = `import.meta.url ${(' + expr + ')}`')
    expect(out).toContain('const d = 10 / 2 / 5')
  })

  it('handles nested template expressions', () => {
    const code = 'const t = `a ${`b ${import.meta.url} c`} d`'
    const out = rewriteImportMetaUrl(code, expr)
    expect(out).toBe('const t = `a ${`b ${(' + expr + ')} c`} d`')
  })

  it('does not rewrite property accesses that only look like import.meta.url', () => {
    const code = 'const a = obj.import.meta.url; const b = myimport.meta.url'
    expect(rewriteImportMetaUrl(code, expr)).toBe(code)
  })

  it('rewrites import.meta.resolve with module and host-root bases', () => {
    const code =
      'const a = import.meta.resolve("./x.js"); const b = import.meta.resolve("/assets/x.css")'
    const out = rewriteImportMetaUrl(code, expr, {
      hostRootUrlExpression: 'new URL("./", document.URL).href'
    })
    expect(out).not.toContain('import.meta.resolve')
    expect(out).toContain('__s.startsWith("/")')
    expect(out).toContain('new URL("./", document.URL).href')
    expect(out).toContain('new URL("mods/m.js", document.URL).href')
  })
})

describe('rewriteImportMetaAssetUrls', () => {
  const resolve = (raw: string): string | null =>
    raw === '/assets/hero-abc.svg' ? 'hero-abc.svg' : null

  it('rewrites root-relative literals used with import.meta.url', () => {
    const code = [
      'const a = new URL(`/assets/hero-abc.svg`, ``+import.meta.url).href',
      'const b = new URL("/assets/hero-abc.svg", import.meta.url)',
      'const c = new URL("/other.svg", import.meta.url)',
      'const d = "/assets/hero-abc.svg"'
    ].join('\n')
    const out = rewriteImportMetaAssetUrls(code, resolve)
    expect(out).toContain('new URL(`hero-abc.svg`, ``+import.meta.url).href')
    expect(out).toContain('new URL("hero-abc.svg", import.meta.url)')
    expect(out).toContain('new URL("/other.svg", import.meta.url)')
    expect(out).toContain('const d = "/assets/hero-abc.svg"')
  })
})

describe('buildInlineModuleCode', () => {
  const modules = new Map<string, LocalModule>([
    [
      'https://example.com/app.js',
      {
        url: 'https://example.com/app.js',
        code: 'import { hello } from "./mods/util.js?v=1"; console.log(hello)'
      }
    ],
    [
      'https://example.com/mods/util.js?v=1',
      {
        url: 'https://example.com/mods/util.js?v=1',
        code: 'import { base } from "./base.js"; export const hello = base + "-ok"'
      }
    ],
    [
      'https://example.com/mods/base.js',
      { url: 'https://example.com/mods/base.js', code: 'export const base = "base"' }
    ]
  ])

  it('inlines a nested import graph as data: URLs', () => {
    const code = buildInlineModuleCode(modules.get('https://example.com/app.js')!, (url) =>
      modules.get(url) ?? null
    )
    expect(code).not.toBeNull()
    expect(code).toContain('data:text/javascript;base64,')
    expect(code).not.toContain('./mods/util.js')
    expect(code).not.toContain('./base.js')

    // The nested module is encoded as base64 and already contains its own
    // dependency as a nested data URL.
    const encoded = /data:text\/javascript;base64,([A-Za-z0-9+/=]+)/.exec(code!)!
    const decoded = Buffer.from(encoded[1], 'base64').toString('utf8')
    expect(decoded).toContain('data:text/javascript;base64,')
    expect(decoded).not.toContain('./base.js')
  })

  it('rewrites import.meta.url for entry and nested data modules', () => {
    const graph = new Map<string, LocalModule>([
      [
        'https://example.com/app.js',
        {
          url: 'https://example.com/app.js',
          code: 'import { u } from "./mods/util.js"; export const asset = new URL("./logo.svg", import.meta.url).href; export const own = import.meta.url; console.log(u)'
        }
      ],
      [
        'https://example.com/mods/util.js',
        {
          url: 'https://example.com/mods/util.js',
          code: 'export const u = new URL("./data.json", import.meta.url).href'
        }
      ]
    ])
    const expressions: Record<string, string> = {
      'https://example.com/app.js': 'new URL("app.js", document.URL).href',
      'https://example.com/mods/util.js': 'new URL("mods/util.js", document.URL).href'
    }
    const code = buildInlineModuleCode(
      graph.get('https://example.com/app.js')!,
      (url) => graph.get(url) ?? null,
      { moduleUrlExpression: (url) => expressions[url] ?? null }
    )
    expect(code).not.toBeNull()
    expect(code).toContain('new URL("app.js", document.URL).href')
    expect(code).not.toContain('import.meta.url')

    const encoded = /data:text\/javascript;base64,([A-Za-z0-9+/=]+)/.exec(code!)!
    const nested = Buffer.from(encoded[1], 'base64').toString('utf8')
    expect(nested).toContain('new URL("mods/util.js", document.URL).href')
    expect(nested).not.toContain('import.meta.url')
  })

  it('leaves import.meta.url unchanged when no module URL expression is provided', () => {
    const mod: LocalModule = {
      url: 'https://example.com/app.js',
      code: 'export const own = import.meta.url'
    }
    expect(buildInlineModuleCode(mod, () => null)).toBe('export const own = import.meta.url')
  })

  it('bridges dynamic-import cycles back to a shared chunk (Vite chunk shape)', () => {
    const graph = new Map<string, LocalModule>([
      [
        'https://example.com/assets/index.js',
        {
          url: 'https://example.com/assets/index.js',
          code: 'const shared = () => "shared"; import(`./lazy.js`).then((m) => m.run()); export{shared as n};'
        }
      ],
      [
        'https://example.com/assets/lazy.js',
        {
          url: 'https://example.com/assets/lazy.js',
          code: 'import{n as s}from"./index.js"; const run = () => s(); export{run as default};'
        }
      ]
    ])
    const code = buildInlineModuleCode(
      graph.get('https://example.com/assets/index.js')!,
      (url) => graph.get(url) ?? null
    )
    expect(code).not.toBeNull()
    expect(code).not.toContain('./lazy.js')
    expect(code).toContain('__webscoopModuleExports')
    expect(code).toContain('"n": (typeof shared === \'undefined\' ? undefined : shared)')

    const lazyMatch = /data:text\/javascript;base64,([A-Za-z0-9+/=]+)/.exec(code!)!
    const lazyCode = Buffer.from(lazyMatch[1], 'base64').toString('utf8')
    expect(lazyCode).toContain('export{run as default}')
    expect(lazyCode).not.toContain('./index.js')
    expect(lazyCode).toContain('"default": (typeof run === \'undefined\' ? undefined : run)')

    const shimMatch = /data:text\/javascript;base64,([A-Za-z0-9+/=]+)/.exec(lazyCode)!
    const shimCode = Buffer.from(shimMatch[1], 'base64').toString('utf8')
    expect(shimCode).toContain('export { __ws_0 as n };')
  })

  it('rewrites root-relative Vite asset references and import.meta.resolve', () => {
    const mod: LocalModule = {
      url: 'https://example.com/assets/app.js',
      code: 'const hero = new URL(`/assets/hero-abc.svg`, ``+import.meta.url).href; const dep = import.meta.resolve("/assets/lazy.css");'
    }
    const code = buildInlineModuleCode(mod, () => null, {
      moduleUrlExpression: () => 'new URL("assets/app.js", document.URL).href',
      moduleHostUrlExpression: () => 'new URL("./", document.URL).href',
      resolveAssetUrl: (_moduleUrl, rawUrl) =>
        rawUrl === '/assets/hero-abc.svg' ? 'hero-abc.svg' : null
    })
    expect(code).toContain('new URL(`hero-abc.svg`,')
    expect(code).toContain('new URL("./", document.URL).href')
    expect(code).not.toContain('import.meta.resolve')
  })

  it('returns null for static circular module graphs', () => {
    const cyclic = new Map<string, LocalModule>([
      ['https://example.com/a.js', { url: 'https://example.com/a.js', code: 'import "./b.js"' }],
      ['https://example.com/b.js', { url: 'https://example.com/b.js', code: 'import "./a.js"' }]
    ])
    expect(
      buildInlineModuleCode(cyclic.get('https://example.com/a.js')!, (url) => cyclic.get(url) ?? null)
    ).toBeNull()
  })

  it('enforces the size limit', () => {
    const big = new Map<string, LocalModule>([
      ['https://example.com/app.js', { url: 'https://example.com/app.js', code: 'x'.repeat(200) }]
    ])
    expect(
      buildInlineModuleCode(big.get('https://example.com/app.js')!, (url) => big.get(url) ?? null, {
        maxBytes: 100
      })
    ).toBeNull()
  })
})

describe('inlineHtmlModuleScripts', () => {
  const entry: LocalModule = { url: 'https://example.com/app.js', code: 'window.ran = 1' }

  function inline(html: string, src: string): ReturnType<typeof inlineHtmlModuleScripts> {
    return inlineHtmlModuleScripts(html, {
      pageUrl: 'https://example.com/index.html',
      resolveScriptSrc: (value) => (value === src ? entry : null),
      loadModule: () => null
    })
  }

  it('replaces an external module script with an inline module', () => {
    const result = inline(
      '<html><head></head><body><script type="module" crossorigin src="./app.js" id="app"></script></body></html>',
      './app.js'
    )
    expect(result.inlined).toBe(1)
    expect(result.skipped).toBe(0)
    expect(result.html).toContain('<script type="module" id="app">window.ran = 1</script>')
    expect(result.html).not.toContain('src="./app.js"')
    expect(result.html).not.toContain('crossorigin')
  })

  it('handles reversed attributes and unquoted type values', () => {
    const result = inline('<script src="./app.js" type=module></script>', './app.js')
    expect(result.inlined).toBe(1)
    expect(result.html).toContain('<script type="module">window.ran = 1</script>')
    expect(result.html).toContain('data-webscoop-preload-guard="1"')
  })

  it('leaves classic scripts and unknown module sources untouched', () => {
    const html = '<script src="./app.js"></script><script type="module" src="./other.js"></script>'
    const result = inline(html, './app.js')
    expect(result.inlined).toBe(0)
    expect(result.skipped).toBe(0)
    expect(result.html).toBe(html)
  })

  it('counts module scripts as skipped when their graph cannot be inlined', () => {
    const result = inlineHtmlModuleScripts('<script type="module" src="./app.js"></script>', {
      pageUrl: 'https://example.com/index.html',
      resolveScriptSrc: () => ({ url: 'https://example.com/app.js', code: 'import "./app.js"' }),
      loadModule: (url) =>
        url === 'https://example.com/app.js'
          ? { url, code: 'import "./app.js"' }
          : null
    })
    expect(result.inlined).toBe(0)
    expect(result.skipped).toBe(1)
    expect(result.html).toBe('<script type="module" src="./app.js"></script>')
  })

  it('strips modulepreload links and escapes closing script tags', () => {
    const html =
      '<link rel="modulepreload" href="./app.js"><script type="module" src="./app.js"></script>'
    const result = inlineHtmlModuleScripts(html, {
      pageUrl: 'https://example.com/index.html',
      resolveScriptSrc: () => ({ url: 'https://example.com/app.js', code: 'const s = "</script>"' }),
      loadModule: () => null
    })
    expect(result.html).not.toContain('<link rel="modulepreload"')
    expect(result.html).toContain('const s = "<\\/script>"')
    expect(result.html).toContain('<script type="module">')
  })

  it('injects the runtime modulepreload guard before inlined module scripts', () => {
    const result = inline(
      '<html><head><link rel="stylesheet" href="./app.css"></head><body><script type="module" src="./app.js"></script></body></html>',
      './app.js'
    )
    const guardAt = result.html.indexOf('data-webscoop-preload-guard="1"')
    const moduleAt = result.html.indexOf('<script type="module">')
    expect(guardAt).toBeGreaterThan(-1)
    expect(moduleAt).toBeGreaterThan(guardAt)
    expect(result.html).toContain('rel="stylesheet" href="./app.css"')
  })

  it('does not inject the preload guard when no module is inlined or rewritten', () => {
    const html = '<p>plain page</p>'
    const result = inlineHtmlModuleScripts(html, {
      pageUrl: 'https://example.com/index.html',
      resolveScriptSrc: () => null,
      loadModule: () => null
    })
    expect(result.html).toBe(html)
  })

  it('passes module URL expressions through to inlined external modules', () => {
    const result = inlineHtmlModuleScripts('<script type="module" src="./app.js"></script>', {
      pageUrl: 'https://example.com/index.html',
      resolveScriptSrc: () => ({
        url: 'https://example.com/app.js',
        code: 'window.u = new URL("./a.svg", import.meta.url).href'
      }),
      loadModule: () => null,
      moduleUrlExpression: (url) =>
        url === 'https://example.com/app.js' ? 'new URL("app.js", document.URL).href' : null
    })
    expect(result.html).toContain(
      'window.u = new URL("./a.svg", (new URL("app.js", document.URL).href)).href'
    )
    expect(result.html).not.toContain('import.meta.url')
  })

  it('removes CORS attributes from saved stylesheet links only', () => {
    const html =
      '<link rel="stylesheet" crossorigin integrity="sha256-x" href="./assets/a.css"><link rel="icon" crossorigin href="./fav.ico">'
    const result = inlineHtmlModuleScripts(html, {
      pageUrl: 'https://example.com/index.html',
      resolveScriptSrc: () => null,
      loadModule: () => null
    })
    expect(result.html).toContain('<link rel="stylesheet" href="./assets/a.css">')
    expect(result.html).toContain('<link rel="icon" crossorigin href="./fav.ico">')
  })

  it('rewrites imports in already-inline module scripts relative to the page URL', () => {
    const result = inlineHtmlModuleScripts('<script type="module">import "./dep.js"</script>', {
      pageUrl: 'https://example.com/index.html',
      resolveScriptSrc: () => null,
      loadModule: (url) =>
        url === 'https://example.com/dep.js'
          ? { url, code: 'export const dep = 1' }
          : null
    })
    expect(result.html).toContain(dataUrl('export const dep = 1'))
    expect(result.html).not.toContain('import "./dep.js"')
  })
})

it('reads text with many braces after the word import quickly', () => {
  const code = `// import ${'{a} '.repeat(26)}(\nimport {a, b as c} from "./x.js"`
  const started = performance.now()
  expect(rewriteModuleImports(code, () => './y.js')).toContain('import {a, b as c} from "./y.js"')
  expect(performance.now() - started).toBeLessThan(200)
})
