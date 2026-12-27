/**
 * Makes saved ES-module pages work over file://.
 *
 * Browsers fetch <script type="module" src="..."> and static imports with CORS,
 * and file:// pages have an opaque origin, so those requests are blocked.
 * Inline module scripts are not fetched, and modules imported from data: URLs
 * bypass CORS too. This module rewrites local module scripts and their static
 * / literal dynamic imports to inline code and data: URLs.
 *
 * When a module's offline URL expression is supplied, import.meta.url is
 * rewritten to that saved local file URL. Without this, nested modules run
 * with a data: URL base (which is not hierarchical), so relative asset URLs
 * built with `new URL('./asset', import.meta.url)` fail.
 *
 * Vite-style code splitting can produce a cycle through dynamic imports
 * (entry -> lazy chunk -> shared entry chunk). That shape is bridged by
 * publishing the shared module's exports on globalThis and loading a tiny
 * shim from the lazy chunk. Static cycles cannot be represented as data:
 * URLs and are still left external, as are computed dynamic imports.
 */

export interface LocalModule {
  url: string
  code: string
}

export interface InlineModuleOptions {
  maxDepth?: number
  maxBytes?: number
  /**
   * Returns a JS expression that evaluates to the module's saved offline URL
   * at runtime. When present, import.meta.url in that module is replaced with
   * this expression so relative URLs resolve against the saved mirror.
   * Return null to leave import.meta.url unchanged (for example, inline
   * modules that already use the document URL as their base).
   */
  moduleUrlExpression?: (moduleUrl: string) => string | null
  /**
   * JS expression for the saved host root URL (output-root/<host>/). Used by
   * import.meta.resolve('/asset') replacements to map root-relative URLs.
   */
  moduleHostUrlExpression?: (moduleUrl: string) => string | null
  /**
   * Resolve a root-relative literal in `new URL('/asset', import.meta.url)`
   * to a saved relative asset path (relative to the module's saved file).
   */
  resolveAssetUrl?: (moduleUrl: string, rawUrl: string) => string | null
}

export interface InlineHtmlOptions extends InlineModuleOptions {
  /** Original URL of the saved HTML page (base for inline module imports). */
  pageUrl: string
  /** Resolve a rewritten local <script src="..."> attribute to a saved module. */
  resolveScriptSrc: (src: string) => LocalModule | null
  /** Load another saved module by its original absolute URL. */
  loadModule: (url: string) => LocalModule | null
}

export interface InlineHtmlResult {
  html: string
  /** External module scripts embedded into the page. */
  inlined: number
  /** External module scripts that could not be embedded safely. */
  skipped: number
}

const DEFAULT_MAX_DEPTH = 32
const DEFAULT_MAX_BYTES = 12 * 1024 * 1024

type InlineErrorReason = 'cycle' | 'too-large'

class InlineModuleError extends Error {
  constructor(readonly reason: InlineErrorReason) {
    super(reason)
  }
}

function toDataUrl(code: string): string {
  return `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`
}

/** Relative, root-relative and http(s) specifiers can point at saved modules. */
export function isInlineableModuleSpecifier(specifier: string): boolean {
  const value = specifier.trim()
  if (!value) return false
  if (value.startsWith('data:') || value.startsWith('blob:')) return false
  return (
    value.startsWith('./') ||
    value.startsWith('../') ||
    value.startsWith('/') ||
    /^https?:\/\//i.test(value)
  )
}

export type ModuleImportKind = 'static' | 'dynamic'

/**
 * Replace module specifiers in import/export statements and literal dynamic
 * imports. `resolve` returns the replacement specifier, or null to keep it.
 * All patterns end at the closing quote, so the trailing syntax stays intact.
 */
export function rewriteModuleImports(
  code: string,
  resolve: (specifier: string, kind: ModuleImportKind) => string | null
): string {
  const swap =
    (kind: ModuleImportKind) =>
    (match: string, quote: string, specifier: string): string => {
      const replacement = resolve(specifier, kind)
      if (!replacement) return match
      return match.slice(0, match.length - specifier.length - 2) + quote + replacement + quote
    }
  const swapStatic = swap('static')
  const swapDynamic = swap('dynamic')

  let result = code

  // import ... from "x". The two alternatives must not overlap: text with many
  // braces would take forever.
  result = result.replace(
    /(?<![\w$.])import\s*(?:[^;"'`(){}]|\{[^}]*\})*?\bfrom\s*(["'])([^"'\n]+)\1/g,
    swapStatic
  )

  // import "x"
  result = result.replace(/(?<![\w$.])import\s*(["'])([^"'\n]+)\1/g, swapStatic)

  // export ... from "x"
  result = result.replace(
    /(?<![\w$.])export\s*(?:\*(?:\s*as\s+[\w$]+)?|\{[^}]*\})\s*from\s*(["'])([^"'\n]+)\1/g,
    swapStatic
  )

  // import("x") — the lookahead keeps the closing parenthesis in place
  result = result.replace(
    /(?<![\w$.])import\s*\(\s*(["'])([^"'\n]+)\1(?=\s*\))/g,
    swapDynamic
  )

  // import(`x`) — Vite emits substitution-free template literals
  result = result.replace(
    /(?<![\w$.])import\s*\(\s*`([^`\n]+)`(?=\s*\))/g,
    (match, specifier: string) => {
      if (specifier.includes('${')) return match
      const replacement = resolve(specifier, 'dynamic')
      if (!replacement) return match
      return match.slice(0, match.length - specifier.length - 2) + '`' + replacement + '`'
    }
  )

  return result
}

/**
 * Rewrite root-relative literal URLs in `new URL('/asset', import.meta.url)`
 * (and Vite's template form) to saved relative paths. Runs before
 * rewriteImportMetaUrl so import.meta.url is still present to match on.
 */
export function rewriteImportMetaAssetUrls(
  code: string,
  resolveAsset: (rawUrl: string) => string | null
): string {
  if (!code.includes('import.meta')) return code
  const pattern =
    /(\bnew\s+URL\s*\(\s*)(?:(["'])(\/(?!\/)[^"'\n]*)\2|`(\/(?!\/)[^`$\n]*)`)(\s*,\s*(?:``\s*\+\s*|""\s*\+\s*|''\s*\+\s*)?import\.meta\.url\s*\))/g
  return code.replace(
    pattern,
    (
      match,
      prefix: string,
      quote: string | undefined,
      quotedPath: string | undefined,
      templatePath: string | undefined,
      suffix: string
    ) => {
      const raw = quotedPath ?? templatePath
      if (!raw) return match
      const replacement = resolveAsset(raw)
      if (!replacement) return match
      const literal =
        quotedPath !== undefined ? `${quote}${replacement}${quote}` : `\`${replacement}\``
      return prefix + literal + suffix
    }
  )
}

const REGEX_PREFIX_KEYWORDS = new Set([
  'return',
  'typeof',
  'instanceof',
  'in',
  'of',
  'new',
  'delete',
  'void',
  'throw',
  'case',
  'do',
  'else',
  'yield',
  'await',
  'default'
])

function isIdentifierStart(ch: string): boolean {
  return /[A-Za-z_$]/.test(ch)
}

function isIdentifierPart(ch: string): boolean {
  return /[A-Za-z0-9_$]/.test(ch)
}

export interface ImportMetaUrlOptions {
  hostRootUrlExpression?: string | null
}

/**
 * Replace `import.meta.url` and `import.meta.resolve` expressions while
 * scanning past comments, strings, template literal text and regex literals.
 * Used on inlined module code so nested data: modules see their saved local
 * URL and root-relative asset paths resolve inside the mirror.
 */
export function rewriteImportMetaUrl(
  code: string,
  urlExpression: string,
  options: ImportMetaUrlOptions = {}
): string {
  if (!code.includes('import')) return code

  const replacement = `(${urlExpression})`
  const hostExpression = options.hostRootUrlExpression
    ? `(${options.hostRootUrlExpression})`
    : null
  const resolvePrefix = hostExpression
    ? `if (__s.startsWith("/") && !__s.startsWith("//")) return new URL(__s.slice(1), ${hostExpression}).href;`
    : ''
  const resolveReplacement = `((specifier) => { const __s = String(specifier); ${resolvePrefix} if (__s.startsWith("./") || __s.startsWith("../") || __s.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(__s)) return new URL(__s, ${replacement}).href; throw new TypeError('Failed to resolve module specifier "' + __s + '"'); })`
  let out = ''
  let i = 0
  const n = code.length
  let canStartRegex = true
  let inTemplate = false
  let prevSignificant = ''
  const templateExprBraces: number[] = []

  const copyString = (quote: string): void => {
    const start = i
    i++
    while (i < n) {
      const c = code[i]
      if (c === '\\') {
        i += 2
        continue
      }
      if (c === quote) {
        i++
        break
      }
      if (c === '\n' || c === '\r') break
      i++
    }
    out += code.slice(start, i)
    prevSignificant = 'value'
    canStartRegex = false
  }

  const copyRegex = (): void => {
    const start = i
    i++
    let inClass = false
    while (i < n) {
      const c = code[i]
      if (c === '\\') {
        i += 2
        continue
      }
      if (c === '\n' || c === '\r') break
      if (c === '[') inClass = true
      else if (c === ']') inClass = false
      else if (c === '/' && !inClass) {
        i++
        break
      }
      i++
    }
    while (i < n && isIdentifierPart(code[i])) i++
    out += code.slice(start, i)
    prevSignificant = 'value'
    canStartRegex = false
  }

  while (i < n) {
    const ch = code[i]

    if (inTemplate) {
      if (ch === '\\') {
        out += code.slice(i, i + 2)
        i += 2
        continue
      }
      if (ch === '`') {
        out += ch
        i++
        inTemplate = false
        prevSignificant = 'value'
        canStartRegex = false
        continue
      }
      if (ch === '$' && code[i + 1] === '{') {
        out += '${'
        i += 2
        templateExprBraces.push(0)
        inTemplate = false
        prevSignificant = ''
        canStartRegex = true
        continue
      }
      out += ch
      i++
      continue
    }

    if (/\s/.test(ch)) {
      out += ch
      i++
      continue
    }

    if (ch === '/' && code[i + 1] === '/') {
      const start = i
      i += 2
      while (i < n && code[i] !== '\n' && code[i] !== '\r') i++
      out += code.slice(start, i)
      continue
    }

    if (ch === '/' && code[i + 1] === '*') {
      const start = i
      i += 2
      while (i < n && !(code[i] === '*' && code[i + 1] === '/')) i++
      i = Math.min(n, i + 2)
      out += code.slice(start, i)
      continue
    }

    if (ch === '"' || ch === "'") {
      copyString(ch)
      continue
    }

    if (ch === '`') {
      out += ch
      i++
      inTemplate = true
      continue
    }

    if (ch === '/' && canStartRegex) {
      copyRegex()
      continue
    }

    if (templateExprBraces.length > 0) {
      if (ch === '{') {
        templateExprBraces[templateExprBraces.length - 1]++
        out += ch
        i++
        prevSignificant = '{'
        canStartRegex = true
        continue
      }
      if (ch === '}') {
        const top = templateExprBraces.length - 1
        if (templateExprBraces[top] === 0) {
          templateExprBraces.pop()
          inTemplate = true
          prevSignificant = ''
        } else {
          templateExprBraces[top]--
          prevSignificant = 'value'
        }
        out += ch
        i++
        canStartRegex = false
        continue
      }
    }

    if (isIdentifierStart(ch)) {
      const start = i
      i++
      while (i < n && isIdentifierPart(code[i])) i++
      const word = code.slice(start, i)

      if (word === 'import' && prevSignificant !== '.') {
        const meta = /^\s*\.\s*meta\s*\.\s*(url|resolve)(?![\w$])/.exec(code.slice(i))
        if (meta) {
          out += meta[1] === 'url' ? replacement : resolveReplacement
          i += meta[0].length
          prevSignificant = 'value'
          canStartRegex = false
          continue
        }
      }

      out += word
      prevSignificant = 'value'
      canStartRegex = REGEX_PREFIX_KEYWORDS.has(word)
      continue
    }

    if (ch >= '0' && ch <= '9') {
      const start = i
      i++
      while (i < n && /[0-9A-Za-z_.]/.test(code[i])) i++
      out += code.slice(start, i)
      prevSignificant = 'value'
      canStartRegex = false
      continue
    }

    if (ch === '.') {
      out += ch
      i++
      prevSignificant = '.'
      canStartRegex = false
      continue
    }

    if ((ch === '+' || ch === '-') && code[i + 1] === ch) {
      out += ch + ch
      i += 2
      prevSignificant = 'value'
      canStartRegex = false
      continue
    }

    if (ch === ')' || ch === ']' || ch === '}') {
      out += ch
      i++
      prevSignificant = 'value'
      canStartRegex = false
      continue
    }

    out += ch
    i++
    prevSignificant = ch
    canStartRegex = true
  }

  return out
}

interface ModuleExportBinding {
  local: string
  exported: string
}

interface ModuleExportInfo {
  exports: ModuleExportBinding[]
}

const IDENTIFIER_NAME = /^[A-Za-z_$][A-Za-z0-9_$]*$/
const INLINE_EXPORTS_GLOBAL = '__webscoopModuleExports'

/**
 * Read the `export { local as exported }` clauses emitted by Rollup/Vite at
 * the end of chunks. Other export forms return null so inlining falls back to
 * skipping cyclic graphs instead of generating a wrong bridge.
 */
function analyzeModuleExports(code: string): ModuleExportInfo | null {
  const bindings: ModuleExportBinding[] = []
  const seen = new Set<string>()
  const exportClause = /(?<![\w$.])export\s*\{([^}]*)\}\s*(from\b)?/g

  for (const match of code.matchAll(exportClause)) {
    if (match[2]) return null // re-export clause
    for (const rawItem of match[1].split(',')) {
      const item = rawItem.trim()
      if (!item) continue
      const parts = item.split(/\s+as\s+/)
      const local = parts[0].trim()
      const exported = (parts[1] ?? parts[0]).trim()
      if (!IDENTIFIER_NAME.test(local) || !IDENTIFIER_NAME.test(exported)) return null
      if (seen.has(exported)) return null
      seen.add(exported)
      bindings.push({ local, exported })
    }
  }

  const withoutClauses = code.replace(exportClause, ' ')
  if (
    /(?<![\w$.])export\s*(?:\*|default\b|(?:async\s+)?(?:function|class|const|let|var)\b)/.test(
      withoutClauses
    )
  ) {
    return null
  }

  return { exports: bindings }
}

function buildExportPublisher(moduleUrl: string, info: ModuleExportInfo): string {
  const entries = info.exports
    .map(
      ({ local, exported }) =>
        `${JSON.stringify(exported)}: (typeof ${local} === 'undefined' ? undefined : ${local})`
    )
    .join(', ')
  return `\n;(globalThis.${INLINE_EXPORTS_GLOBAL} = globalThis.${INLINE_EXPORTS_GLOBAL} || {})[${JSON.stringify(moduleUrl)}] = { ${entries} };\n`
}

function buildExportShim(moduleUrl: string, info: ModuleExportInfo): string {
  const lookup = `(globalThis.${INLINE_EXPORTS_GLOBAL} && globalThis.${INLINE_EXPORTS_GLOBAL}[${JSON.stringify(moduleUrl)}]) || {}`
  const lines = [`const __ws = ${lookup};`]
  let namedIndex = 0
  for (const { exported } of info.exports) {
    if (exported === 'default') {
      lines.push('export default __ws["default"];')
    } else {
      lines.push(`const __ws_${namedIndex} = __ws[${JSON.stringify(exported)}];`)
      lines.push(`export { __ws_${namedIndex} as ${exported} };`)
      namedIndex++
    }
  }
  if (info.exports.length === 0) lines.push('export {};')
  return lines.join('\n')
}

/**
 * Build inline module code for `entry`, recursively replacing imports of saved
 * local modules with data: URLs. Returns null when the graph cannot be inlined
 * safely (cycle, depth or size limit).
 */
export function buildInlineModuleCode(
  entry: LocalModule,
  loadModule: (url: string) => LocalModule | null,
  options: InlineModuleOptions = {}
): string | null {
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
  const cache = new Map<string, string>()
  const exportInfoCache = new Map<string, ModuleExportInfo | null>()
  const stack = new Map<string, { dynamicEdges: number; module: LocalModule }>()

  const getExportInfo = (module: LocalModule): ModuleExportInfo | null => {
    if (exportInfoCache.has(module.url)) return exportInfoCache.get(module.url) ?? null
    const info = analyzeModuleExports(module.code)
    exportInfoCache.set(module.url, info)
    return info
  }

  const transform = (module: LocalModule, depth: number, dynamicEdges: number): string => {
    const cached = cache.get(module.url)
    if (cached !== undefined) return cached
    if (stack.has(module.url)) throw new InlineModuleError('cycle')
    if (depth > maxDepth) throw new InlineModuleError('too-large')

    stack.set(module.url, { dynamicEdges, module })
    try {
      let rewritten = rewriteModuleImports(module.code, (specifier, kind) => {
        if (!isInlineableModuleSpecifier(specifier)) return null
        let resolvedUrl: string
        try {
          const parsed = new URL(specifier, module.url)
          parsed.hash = ''
          resolvedUrl = parsed.toString()
        } catch {
          return null
        }
        const target = loadModule(resolvedUrl)
        if (!target) return null
        const nextDynamicEdges = dynamicEdges + (kind === 'dynamic' ? 1 : 0)

        const active = stack.get(resolvedUrl) ?? stack.get(target.url)
        if (active) {
          // Vite-style shared chunk back-import: the ancestor was reached
          // through a dynamic import, so it has already finished evaluating
          // when the back-importer runs. Publish its exports through a global
          // shim instead of embedding the ancestor a second time.
          if (nextDynamicEdges <= active.dynamicEdges) throw new InlineModuleError('cycle')
          const info = getExportInfo(active.module)
          if (!info) throw new InlineModuleError('cycle')
          return toDataUrl(buildExportShim(active.module.url, info))
        }

        const dataUrl = toDataUrl(transform(target, depth + 1, nextDynamicEdges))
        if (dataUrl.length > maxBytes) throw new InlineModuleError('too-large')
        return dataUrl
      })

      if (options.resolveAssetUrl) {
        rewritten = rewriteImportMetaAssetUrls(rewritten, (rawUrl) =>
          options.resolveAssetUrl!(module.url, rawUrl)
        )
      }
      const urlExpression = options.moduleUrlExpression?.(module.url) ?? null
      if (urlExpression) {
        rewritten = rewriteImportMetaUrl(rewritten, urlExpression, {
          hostRootUrlExpression: options.moduleHostUrlExpression?.(module.url) ?? null
        })
      }

      const info = getExportInfo(module)
      if (info && info.exports.length > 0) rewritten += buildExportPublisher(module.url, info)

      if (rewritten.length > maxBytes) throw new InlineModuleError('too-large')
      cache.set(module.url, rewritten)
      return rewritten
    } finally {
      stack.delete(module.url)
    }
  }

  try {
    return transform(entry, 0, 0)
  } catch {
    return null
  }
}

interface HtmlAttribute {
  name: string
  value: string
  raw: string
}

function parseAttributes(raw: string): HtmlAttribute[] {
  const attributes: HtmlAttribute[] = []
  const pattern = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
  for (const match of raw.matchAll(pattern)) {
    attributes.push({
      name: match[1],
      value: match[2] ?? match[3] ?? match[4] ?? '',
      raw: match[0]
    })
  }
  return attributes
}

function getAttribute(attributes: HtmlAttribute[], name: string): string | null {
  const found = attributes.find((attr) => attr.name.toLowerCase() === name)
  return found ? found.value : null
}

function escapeInlineScript(code: string): string {
  return code.replace(/<\/script/gi, '<\\/script')
}

/**
 * Runtime modulepreload links inserted by Vite's preload helper would make
 * Chrome fetch saved file:// chunks with CORS and log console errors. Inlined
 * modules are already loaded from data: URLs, so script preload hints are not
 * needed. This guard drops those links before they reach <head> while leaving
 * stylesheet preloads (including Vite's lazy CSS links) intact.
 */
const MODULE_PRELOAD_GUARD =
  '<script data-webscoop-preload-guard="1">(function(){var h=document.head;if(!h)return;function blocked(n){if(!n||n.tagName!=="LINK")return false;var r=String(n.rel||"").toLowerCase();if(r==="modulepreload")return true;return r==="preload"&&String(n.as||"").toLowerCase()==="script";}["appendChild","insertBefore"].forEach(function(m){var o=h[m];if(typeof o!=="function")return;h[m]=function(){for(var i=0;i<arguments.length;i++){if(blocked(arguments[i]))return arguments[i];}return o.apply(this,arguments);};});["append","prepend"].forEach(function(m){var o=h[m];if(typeof o!=="function")return;h[m]=function(){var a=[];for(var i=0;i<arguments.length;i++){if(!blocked(arguments[i]))a.push(arguments[i]);}return o.apply(this,a);};});})();</script>'

function injectModulePreloadGuard(html: string): string {
  const headOpen = /<head\b[^>]*>/i
  if (headOpen.test(html)) {
    return html.replace(headOpen, (tag) => `${tag}\n    ${MODULE_PRELOAD_GUARD}`)
  }
  const moduleScript =
    /<script\b[^>]*\btype\s*=\s*(?:"module"|'module'|module(?=[\s>]))[^>]*>/i
  if (moduleScript.test(html)) {
    return html.replace(moduleScript, (tag) => `${MODULE_PRELOAD_GUARD}${tag}`)
  }
  return MODULE_PRELOAD_GUARD + html
}

/**
 * Replace saved <script type="module" src="..."> tags with inline module
 * scripts and rewrite inline module imports. Modulepreload hints are removed
 * because they cannot load over file:// and are unnecessary once inlined.
 */
export function inlineHtmlModuleScripts(
  html: string,
  options: InlineHtmlOptions
): InlineHtmlResult {
  let inlined = 0
  let skipped = 0
  let inlineRewritten = false

  // Drop modulepreload links: they would fail with CORS on file:// and every
  // module they preloaded is either inlined or imported by the page's scripts.
  // Also drop crossorigin/integrity from local stylesheet links (Vite adds
  // them by default, but file:// stylesheets fail CORS when crossorigin is set).
  let result = html.replace(/<link\b([^>]*)>/gi, (tag, rawAttrs: string) => {
    const attrs = parseAttributes(rawAttrs)
    const rel = getAttribute(attrs, 'rel')
    const relTokens = (rel || '').toLowerCase().split(/\s+/).filter(Boolean)
    if (relTokens.includes('modulepreload')) return ''
    if (
      relTokens.includes('stylesheet') &&
      attrs.some((attr) => ['crossorigin', 'integrity'].includes(attr.name.toLowerCase()))
    ) {
      const kept = attrs.filter(
        (attr) => !['crossorigin', 'integrity'].includes(attr.name.toLowerCase())
      )
      const extra = kept.length > 0 ? ' ' + kept.map((attr) => attr.raw).join(' ') : ''
      return `<link${extra}>`
    }
    return tag
  })

  result = result.replace(
    /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi,
    (tag, rawAttrs: string, body: string) => {
      const attrs = parseAttributes(rawAttrs)
      const type = (getAttribute(attrs, 'type') || '').trim().toLowerCase()
      if (type !== 'module') return tag

      const src = getAttribute(attrs, 'src')
      if (!src) {
        // Inline module: rewrite its imports relative to the page URL.
        const rewritten = buildInlineModuleCode(
          { url: options.pageUrl, code: body },
          options.loadModule,
          options
        )
        if (rewritten === null) return tag
        if (rewritten === body) return tag
        inlineRewritten = true
        return `<script${rawAttrs}>${escapeInlineScript(rewritten)}</script>`
      }

      const entry = options.resolveScriptSrc(src)
      if (!entry) return tag
      const code = buildInlineModuleCode(entry, options.loadModule, options)
      if (code === null) {
        skipped++
        return tag
      }

      inlined++
      const kept = attrs
        .filter((attr) => !['src', 'crossorigin', 'integrity', 'type'].includes(attr.name.toLowerCase()))
        .map((attr) => attr.raw)
      const extra = kept.length > 0 ? ' ' + kept.join(' ') : ''
      return `<script type="module"${extra}>${escapeInlineScript(code)}</script>`
    }
  )

  if (inlined > 0 || inlineRewritten) {
    result = injectModulePreloadGuard(result)
  }

  return { html: result, inlined, skipped }
}
