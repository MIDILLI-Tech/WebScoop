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
 * Limits: circular module graphs cannot be represented as data: URLs, and
 * computed dynamic imports (not string literals) are left untouched.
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

/**
 * Replace module specifiers in import/export statements and literal dynamic
 * imports. `resolve` returns the replacement specifier, or null to keep it.
 * All patterns end at the closing quote, so the trailing syntax stays intact.
 */
export function rewriteModuleImports(
  code: string,
  resolve: (specifier: string) => string | null
): string {
  const swap = (match: string, quote: string, specifier: string): string => {
    const replacement = resolve(specifier)
    if (!replacement) return match
    return match.slice(0, match.length - specifier.length - 2) + quote + replacement + quote
  }

  let result = code

  // import ... from "x"
  result = result.replace(
    /(?<![\w$.])import\s*(?:[^;"'`()]|\{[^}]*\})*?\bfrom\s*(["'])([^"'\n]+)\1/g,
    swap
  )

  // import "x"
  result = result.replace(/(?<![\w$.])import\s*(["'])([^"'\n]+)\1/g, swap)

  // export ... from "x"
  result = result.replace(
    /(?<![\w$.])export\s*(?:\*(?:\s*as\s+[\w$]+)?|\{[^}]*\})\s*from\s*(["'])([^"'\n]+)\1/g,
    swap
  )

  // import("x") — the lookahead keeps the closing parenthesis in place
  result = result.replace(
    /(?<![\w$.])import\s*\(\s*(["'])([^"'\n]+)\1(?=\s*\))/g,
    swap
  )

  return result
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

/**
 * Replace `import.meta.url` expressions with `urlExpression` while scanning
 * past comments, strings, template literal text and regex literals. Used on
 * inlined module code so nested data: modules see their saved local URL.
 */
export function rewriteImportMetaUrl(code: string, urlExpression: string): string {
  if (!code.includes('import')) return code

  const replacement = `(${urlExpression})`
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
        const meta = /^\s*\.\s*meta\s*\.\s*url(?![\w$])/.exec(code.slice(i))
        if (meta) {
          out += replacement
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

  const transform = (module: LocalModule, depth: number, stack: Set<string>): string => {
    const cached = cache.get(module.url)
    if (cached !== undefined) return cached
    if (stack.has(module.url)) throw new InlineModuleError('cycle')
    if (depth > maxDepth) throw new InlineModuleError('too-large')

    stack.add(module.url)
    let rewritten = rewriteModuleImports(module.code, (specifier) => {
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
      const dataUrl = toDataUrl(transform(target, depth + 1, stack))
      if (dataUrl.length > maxBytes) throw new InlineModuleError('too-large')
      return dataUrl
    })
    const urlExpression = options.moduleUrlExpression?.(module.url) ?? null
    if (urlExpression) {
      rewritten = rewriteImportMetaUrl(rewritten, urlExpression)
    }
    stack.delete(module.url)

    if (rewritten.length > maxBytes) throw new InlineModuleError('too-large')
    cache.set(module.url, rewritten)
    return rewritten
  }

  try {
    return transform(entry, 0, new Set())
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

  // Drop modulepreload links: they would fail with CORS on file:// and every
  // module they preloaded is either inlined or imported by the page's scripts.
  let result = html.replace(/<link\b([^>]*)>/gi, (tag, rawAttrs: string) => {
    const attrs = parseAttributes(rawAttrs)
    const rel = getAttribute(attrs, 'rel')
    if (rel && rel.toLowerCase().split(/\s+/).includes('modulepreload')) return ''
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

  return { html: result, inlined, skipped }
}
