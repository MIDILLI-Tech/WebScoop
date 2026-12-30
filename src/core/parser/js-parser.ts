import type { DiscoveredUrl } from '../types'

/**
 * Best-effort URL extraction from JavaScript source code.
 * This is inherently imperfect — not all URLs can be statically detected.
 * We scan for common patterns: string literals containing URLs,
 * dynamic import paths, fetch/XMLHttpRequest calls, and known loaders.
 */
/** Common analytics/tracker endpoints — never worth mirroring. */
const TRACKER_HINTS =
  /(google-analytics|googletagmanager|doubleclick|facebook\.net|connect\.facebook|hotjar|segment\.io|segment\.com|mixpanel|clarity\.ms|scorecardresearch|criteo|taboola|adservice|adnxs)/i

/** Browsers load only these; "vue" or "lodash" is the name of a package. */
const IMPORT_ADDRESS = /^(\.{0,2}\/|https?:\/\/)/i

interface JsToken {
  type: 'word' | 'string' | 'punct'
  value: string
  /** On ")" and "}": a statement follows, so "/" starts a regex and does not divide. */
  endsStatement?: boolean
}

const JS_WORD = /[A-Za-z_$][\w$]*/y
const REGEX_PREFIX_KEYWORDS = /^(?:return|case|throw|typeof|void|delete|in|of|yield|await|else|do|new)$/

/** True when the "(" or "{" that comes next opens a condition or a block of statements. */
function opensStatement(bracket: string, tokens: JsToken[]): boolean {
  const previous = tokens[tokens.length - 1]
  if (bracket === '(') return previous?.type === 'word' && /^(?:if|while|for|with)$/.test(previous.value)
  if (!previous) return true
  if (previous.type === 'word') return /^(?:else|do|try|finally)$/.test(previous.value)
  return previous.type === 'punct' && [')', ';', '{', '}'].includes(previous.value)
}

function isRegexStart(tokens: JsToken[]): boolean {
  const previous = tokens[tokens.length - 1]
  if (!previous) return true
  if (previous.type === 'string') return false
  if (previous.type === 'word') return REGEX_PREFIX_KEYWORDS.test(previous.value)
  if (previous.value === ')' || previous.value === '}') return !!previous.endsStatement
  // "i++ / 2" divides
  const before = tokens[tokens.length - 2]
  if (/^[+-]$/.test(previous.value) && before?.value === previous.value) {
    const operand = tokens[tokens.length - 3]
    if (operand && (operand.type === 'word' || operand.value === ')' || operand.value === ']')) return false
  }
  return previous.value !== ']'
}

/** End of a quoted string, or of an unterminated one at a line break. */
function skipQuoted(source: string, start: number, quote: string): number {
  let i = start + 1
  while (i < source.length && source[i] !== quote && source[i] !== '\n' && source[i] !== '\r') {
    i += source[i] === '\\' ? 2 : 1
  }
  return i < source.length && source[i] === quote ? i + 1 : i
}

/** End of a template literal, including nested backticks in ${...} expressions. */
function skipTemplate(source: string, start: number): number {
  let i = start + 1
  while (i < source.length) {
    const char = source[i]
    if (char === '\\') {
      i += 2
    } else if (char === '`') {
      return i + 1
    } else if (char === '$' && source[i + 1] === '{') {
      i += 2
      let depth = 1
      while (i < source.length && depth > 0) {
        const inner = source[i]
        if (inner === '"' || inner === "'") i = skipQuoted(source, i, inner)
        else if (inner === '`') i = skipTemplate(source, i)
        else if (inner === '{') {
          depth++
          i++
        } else if (inner === '}') {
          depth--
          i++
        } else {
          i++
        }
      }
    } else {
      i++
    }
  }
  return i
}

/** Words and strings of JavaScript, without comments, template text or regex bodies. */
function tokenizeJs(source: string): JsToken[] {
  const tokens: JsToken[] = []
  const openBrackets: boolean[] = []
  let i = 0
  const length = source.length
  while (i < length) {
    const char = source[i]
    if (/\s/.test(char)) {
      i++
      continue
    }
    if (char === '/' && source[i + 1] === '/') {
      i += 2
      while (i < length && source[i] !== '\n' && source[i] !== '\r') i++
      continue
    }
    if (char === '/' && source[i + 1] === '*') {
      i += 2
      while (i < length && !(source[i] === '*' && source[i + 1] === '/')) i++
      i = Math.min(length, i + 2)
      continue
    }
    if (char === '"' || char === "'") {
      const end = skipQuoted(source, i, char)
      if (end - i > 1 && source[end - 1] === char) {
        tokens.push({ type: 'string', value: source.slice(i + 1, end - 1) })
      }
      i = end
      continue
    }
    if (char === '`') {
      i = skipTemplate(source, i)
      continue
    }
    if (char === '/' && isRegexStart(tokens)) {
      i++
      let inClass = false
      while (i < length) {
        const current = source[i]
        if (current === '\\') {
          i += 2
          continue
        }
        if (current === '[') inClass = true
        else if (current === ']') inClass = false
        else if (current === '/' && !inClass) {
          i++
          break
        } else if (current === '\n' || current === '\r') {
          break
        }
        i++
      }
      while (i < length && /[a-z]/i.test(source[i])) i++
      tokens.push({ type: 'word', value: 'regex' })
      continue
    }
    JS_WORD.lastIndex = i
    const word = JS_WORD.exec(source)
    if (word) {
      tokens.push({ type: 'word', value: word[0] })
      i = JS_WORD.lastIndex
      continue
    }
    if (char >= '0' && char <= '9') {
      while (i < length && /[\w.]/.test(source[i])) i++
      tokens.push({ type: 'word', value: '0' })
      continue
    }
    if (char === '(' || char === '{') openBrackets.push(opensStatement(char, tokens))
    const endsStatement = char === ')' || char === '}' ? openBrackets.pop() : undefined
    tokens.push({ type: 'punct', value: char, endsStatement })
    i++
  }
  return tokens
}

/** Addresses that a script imports; package names such as "vue" are left out. */
export function findImports(source: string, isModule = true): string[] {
  const tokens = tokenizeJs(source)
  const imports: string[] = []
  const add = (value: string): void => {
    const specifier = value.trim()
    if (IMPORT_ADDRESS.test(specifier)) imports.push(specifier)
  }

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token.type !== 'word') continue
    const previous = tokens[i - 1]
    // Method calls such as obj.import(...) are not the import keyword.
    if (previous && (previous.value === '.' || previous.value === '#')) continue

    if (token.value === 'import') {
      const next = tokens[i + 1]
      if (!next) continue
      if (next.type === 'punct' && next.value === '(') {
        const specifier = tokens[i + 2]
        const close = tokens[i + 3]
        if (specifier?.type === 'string' && close?.type === 'punct' && close.value === ')') {
          add(specifier.value)
          i += 3
        }
        continue
      }
      if (!isModule) continue
      if (next.type === 'string') {
        add(next.value)
        i += 1
        continue
      }
      for (let j = i + 1; j < tokens.length; j++) {
        const current = tokens[j]
        const specifier = tokens[j + 1]
        // A binding may itself be named "from": import { from as x } from "y".
        if (current.type === 'word' && current.value === 'from' && specifier?.type === 'string') {
          add(specifier.value)
          i = j + 1
          break
        }
        const clausePart =
          current.type === 'word' ||
          // import { "a-b" as c } from "y"
          (specifier?.type === 'word' && specifier.value === 'as') ||
          (current.type === 'punct' && ['{', '}', ',', '*'].includes(current.value))
        if (!clausePart) break
      }
      continue
    }

    if (isModule && token.value === 'export') {
      let j = i + 1
      if (tokens[j]?.type === 'punct' && tokens[j].value === '*') {
        j++
        if (tokens[j]?.type === 'word' && tokens[j].value === 'as') j += 2
      } else if (tokens[j]?.type === 'punct' && tokens[j].value === '{') {
        let depth = 1
        j++
        while (j < tokens.length && depth > 0) {
          if (tokens[j].type === 'punct' && tokens[j].value === '{') depth++
          else if (tokens[j].type === 'punct' && tokens[j].value === '}') depth--
          j++
        }
      } else {
        continue
      }
      const specifier = tokens[j + 1]
      if (tokens[j]?.type === 'word' && tokens[j].value === 'from' && specifier?.type === 'string') {
        add(specifier.value)
        i = j + 1
      }
    }
  }
  return imports
}

export function parseJs(source: string, baseUrl: string): DiscoveredUrl[] {
  const urls: DiscoveredUrl[] = []
  const seen = new Set<string>()

  // Pattern 1: Full URLs in string literals (exclude template-literal
  // leftovers and punctuation that commonly trails wiki-style URLs)
  const fullUrlPattern = /['"`](https?:\/\/[^'"`\s}{(),;]+)['"`]/gi
  for (const match of source.matchAll(fullUrlPattern)) {
    add(match[1])
  }

  // Pattern 2: Absolute paths (starting with /)
  const absolutePathPattern = /['"`](\/[a-zA-Z0-9_./-]+\.[a-zA-Z0-9]{1,10})['"`]/g
  for (const match of source.matchAll(absolutePathPattern)) {
    const path = match[1]
    if (isLikelyAsset(path)) add(path)
  }

  // Pattern 3: Relative paths to common asset files
  const relativeAssetPattern = /['"`](\.{0,2}\/[a-zA-Z0-9_./-]+\.(js|css|png|jpe?g|gif|svg|webp|woff2?|ttf|json|html?))['"`]/gi
  for (const match of source.matchAll(relativeAssetPattern)) {
    add(match[1])
  }

  // Pattern 4: Dynamic import()
  const dynamicImportPattern = /import\(\s*['"`]([^'"`]+)['"`]\s*\)/g
  for (const match of source.matchAll(dynamicImportPattern)) {
    if (IMPORT_ADDRESS.test(match[1].trim())) add(match[1])
  }

  // Pattern 5: Webpack/Vite chunk patterns (path-anchored only; bare
  // filenames like "chunks/x.js" resolve against the bundle's own directory
  // and produce bogus doubled paths)
  const chunkPattern = /['"](\.{0,2}\/[\w./-]*chunk[\w./-]*\.js)['"]/gi
  for (const match of source.matchAll(chunkPattern)) {
    add(match[1])
  }

  // Pattern 6: Common asset loading patterns
  const srcPattern = /\.(?:src|href|poster|url|backgroundImage)\s*=\s*['"`]([^'"`\s]+)['"`]/g
  for (const match of source.matchAll(srcPattern)) {
    if (isLikelyAsset(match[1])) add(match[1])
  }

  // Pattern 7: ES module imports/exports and literal dynamic imports
  // (covers module specifiers with query strings that the asset patterns miss).
  for (const specifier of findImports(source)) add(specifier)

  return urls

  function add(rawUrl: string): void {
    const trimmed = rawUrl.trim()
    if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('#')) return
    // Unresolvable template-literal fragments (e.g. `${base}/chunk.js`)
    if (trimmed.includes('${')) return
    if (TRACKER_HINTS.test(trimmed)) return
    if (seen.has(trimmed)) return
    seen.add(trimmed)

    try {
      const resolved = new URL(trimmed, baseUrl).toString()
      urls.push({
        url: resolved,
        type: guessType(trimmed),
        sourceUrl: baseUrl,
        sourceAttribute: 'js-scan'
      })
    } catch {
      // skip
    }
  }
}

function isLikelyAsset(path: string): boolean {
  return /\.(js|css|html?|png|jpe?g|gif|svg|webp|ico|avif|woff2?|ttf|otf|eot|json|xml|mp[34]|webm|ogg|wav|pdf)$/i.test(path)
}

function guessType(url: string): DiscoveredUrl['type'] {
  const path = url.split(/[?#]/)[0]
  if (/\.(html?|php|asp)$/i.test(path)) return 'html'
  if (/\.css$/i.test(path)) return 'css'
  if (/\.(js|mjs|cjs)$/i.test(path)) return 'js'
  if (/\.(png|jpe?g|gif|svg|webp|ico|avif|bmp)$/i.test(path)) return 'image'
  if (/\.(woff2?|ttf|otf|eot)$/i.test(path)) return 'font'
  if (/\.(mp[34]|webm|ogg|wav|flac)$/i.test(path)) return 'media'
  return 'other'
}
