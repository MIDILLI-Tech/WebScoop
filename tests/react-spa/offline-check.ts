/**
 * Opens saved pages via file:// in headless Chromium and checks that:
 * - the React SPA boots offline (ES module script was inlined) and reads data
 *   through the injected AJAX bridge;
 * - an ES module graph page (static import with query + literal dynamic
 *   import) executes from file:// after inlining, and relative assets
 *   resolved via import.meta.url load from the saved local files;
 * - a Vite-style module graph (dynamic-import cycle back to the entry chunk,
 *   import.meta.resolve and root-relative new URL('/assets/...', import.meta.url))
 *   executes offline and resolves its assets to saved local files.
 *
 * Chromium is launched with --no-sandbox because this is a local test harness
 * for fixture files; the app itself keeps the sandbox on by default.
 */
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import puppeteer from 'puppeteer-core'
import { JsRenderer } from '../../src/core/renderer'

async function main(): Promise<void> {
  const files = process.argv.slice(2)
  if (files.length < 3) {
    console.error(
      'Usage: tsx tests/react-spa/offline-check.ts <home.html> <chunk.html> <vite-cycle.html>'
    )
    process.exit(1)
  }
  const [homeFile, chunkFile, viteFile] = files

  const chromiumPath = process.env.CHROMIUM_PATH || (await JsRenderer.findChromiumPath())
  if (!chromiumPath) {
    console.error('offline-check: no Chromium found')
    process.exit(1)
  }

  const failures: string[] = []
  const check = (name: string, condition: boolean, detail = ''): void => {
    console.log(condition ? `  PASS  ${name}` : `  FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
    if (!condition) failures.push(name)
  }
  const savedFilePath = (url: string | null): string | null => {
    if (!url || !url.startsWith('file:')) return null
    try {
      return fileURLToPath(new URL(url))
    } catch {
      return null
    }
  }

  const browser = await puppeteer.launch({
    executablePath: chromiumPath,
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
  })

  try {
    // ---- Home page (React SPA) ----
    const home = await browser.newPage()
    const homeErrors: string[] = []
    home.on('pageerror', (err) => homeErrors.push(err instanceof Error ? err.message : String(err)))
    await home.goto(pathToFileURL(resolve(homeFile)).href, { waitUntil: 'load' })
    await home
      .waitForFunction(
        () => {
          const w = window as unknown as Record<string, unknown>
          return w.__fixtureMounted === true && typeof w.__fixtureFetched === 'number'
        },
        { timeout: 15_000 }
      )
      .catch(() => {})

    const homeResult = await home.evaluate(async () => {
      const w = window as unknown as Record<string, unknown>
      const text = document.getElementById('root')?.textContent || ''
      const fetchJson = await fetch('/api/items').then((r) => r.json())
      const xhrJson = await new Promise<{ visits: number }>((resolvePromise, rejectPromise) => {
        const xhr = new XMLHttpRequest()
        xhr.open('GET', '/api/stats')
        xhr.onload = () => {
          try {
            resolvePromise(JSON.parse(xhr.responseText))
          } catch (err) {
            rejectPromise(err)
          }
        }
        xhr.onerror = () => rejectPromise(new Error('XHR failed'))
        xhr.send()
      })
      return {
        text,
        mounted: w.__fixtureMounted === true,
        fetchedCount: typeof w.__fixtureFetched === 'number' ? w.__fixtureFetched : null,
        bridge: Boolean(w.__webscoopAjaxBridge),
        fetchedNames: ((fetchJson.items || []) as Array<{ name: string }>).map((item) => item.name),
        xhrVisits: xhrJson.visits
      }
    })

    check('React app boots offline from file://', homeResult.mounted)
    check(
      'React fetched /api/items through the offline bridge',
      homeResult.fetchedCount === 3
    )
    check(
      'Home page shows the data after the offline React render',
      homeResult.text.includes('Alpha Widget') && homeResult.text.includes('Beta Gadget')
    )
    check('Home page shows no fetch error', !homeResult.text.includes('Error:'))
    check(
      'Offline fetch("/api/items") is answered by the bridge',
      homeResult.bridge && homeResult.fetchedNames.includes('Alpha Widget')
    )
    check(
      'Offline XMLHttpRequest("/api/stats") is answered by the bridge',
      homeResult.xhrVisits === 42
    )
    check('Home page has no runtime errors', homeErrors.length === 0, homeErrors.join(' | '))
    await home.close()

    // ---- Module graph page ----
    const chunk = await browser.newPage()
    const chunkErrors: string[] = []
    chunk.on('pageerror', (err) => chunkErrors.push(err instanceof Error ? err.message : String(err)))
    await chunk.goto(pathToFileURL(resolve(chunkFile)).href, { waitUntil: 'load' })
    await chunk
      .waitForFunction(
        () => (document.getElementById('out')?.textContent || '').includes('lazy-ok'),
        { timeout: 15_000 }
      )
      .catch(() => {})

    const chunkResult = await chunk.evaluate(async () => {
      const w = window as unknown as Record<string, unknown>
      const img = document.getElementById('pixel') as HTMLImageElement | null
      let imageLoaded = false
      if (img) {
        if (!img.complete) {
          await new Promise<void>((resolvePromise) => {
            img.addEventListener('load', () => resolvePromise(), { once: true })
            img.addEventListener('error', () => resolvePromise(), { once: true })
            setTimeout(resolvePromise, 3000)
          })
        }
        imageLoaded = img.complete && img.naturalWidth > 0
      }
      return {
        out: document.getElementById('out')?.textContent || '',
        entryRan: w.__chunkEntryRan === true,
        lazyValue: typeof w.__chunkLazyValue === 'string' ? w.__chunkLazyValue : null,
        assetUrl: typeof w.__chunkAssetUrl === 'string' ? w.__chunkAssetUrl : null,
        depModuleUrl: typeof w.__chunkDepModuleUrl === 'string' ? w.__chunkDepModuleUrl : null,
        entryModuleUrl:
          typeof w.__chunkEntryModuleUrl === 'string' ? w.__chunkEntryModuleUrl : null,
        imageLoaded
      }
    })

    check(
      'Saved ES module graph executes from file://',
      chunkResult.out === 'module-graph-ok|lazy-ok',
      chunkResult.out
    )
    check('Static import with query string was inlined', chunkResult.entryRan)
    check('Literal dynamic import was inlined', chunkResult.lazyValue === 'lazy-ok')

    const assetFile = savedFilePath(chunkResult.assetUrl)
    check(
      'Relative asset URL via import.meta.url uses the saved local file',
      Boolean(assetFile && existsSync(assetFile) && readFileSync(assetFile, 'utf-8').includes('<svg')),
      chunkResult.assetUrl ?? String(chunkResult.assetUrl)
    )
    check('Relative asset loads in the page from file://', chunkResult.imageLoaded)
    const depModuleFile = savedFilePath(chunkResult.depModuleUrl)
    check(
      'Nested module import.meta.url points at its saved module file',
      Boolean(depModuleFile && existsSync(depModuleFile) && depModuleFile.endsWith('.js')),
      chunkResult.depModuleUrl ?? String(chunkResult.depModuleUrl)
    )
    const entryModuleFile = savedFilePath(chunkResult.entryModuleUrl)
    check(
      'Entry module import.meta.url points at its saved module file',
      Boolean(entryModuleFile && existsSync(entryModuleFile) && entryModuleFile.endsWith('.js')),
      chunkResult.entryModuleUrl ?? String(chunkResult.entryModuleUrl)
    )
    check('Module page has no runtime errors', chunkErrors.length === 0, chunkErrors.join(' | '))
    await chunk.close()

    // ---- Vite-style module graph page ----
    const vitePage = await browser.newPage()
    const viteErrors: string[] = []
    const viteConsoleErrors: string[] = []
    vitePage.on('pageerror', (err) =>
      viteErrors.push(err instanceof Error ? err.message : String(err))
    )
    vitePage.on('console', (msg) => {
      if (msg.type() === 'error') viteConsoleErrors.push(msg.text())
    })
    await vitePage.goto(pathToFileURL(resolve(viteFile)).href, { waitUntil: 'load' })
    await vitePage
      .waitForFunction(
        () => (document.getElementById('out')?.textContent || '').includes('vite-cycle-ok'),
        { timeout: 15_000 }
      )
      .catch(() => {})

    const viteResult = await vitePage.evaluate(async () => {
      const w = window as unknown as Record<string, unknown>
      const img = document.getElementById('hero') as HTMLImageElement | null
      let imageLoaded = false
      if (img) {
        if (!img.complete) {
          await new Promise<void>((resolvePromise) => {
            img.addEventListener('load', () => resolvePromise(), { once: true })
            img.addEventListener('error', () => resolvePromise(), { once: true })
            setTimeout(resolvePromise, 3000)
          })
        }
        imageLoaded = img.complete && img.naturalWidth > 0
      }
      const outEl = document.getElementById('out')
      return {
        out: outEl?.textContent || '',
        outColor: outEl ? getComputedStyle(outEl).color : '',
        entryRan: w.__viteFixtureEntryRan === true,
        lazyRan: w.__viteFixtureLazyRan === true,
        lazyResult:
          typeof w.__viteFixtureLazyResult === 'string' ? w.__viteFixtureLazyResult : null,
        heroUrl: typeof w.__viteFixtureHeroUrl === 'string' ? w.__viteFixtureHeroUrl : null,
        resolvedCssUrl:
          typeof w.__viteFixtureResolvedCssUrl === 'string'
            ? w.__viteFixtureResolvedCssUrl
            : null,
        preloadConnected: w.__viteFixturePreloadConnected === true,
        runtimeStyleConnected: w.__viteFixtureRuntimeStyleConnected === true,
        imageLoaded
      }
    })

    check(
      'Vite-style dynamic-import cycle executes from file://',
      viteResult.entryRan &&
        viteResult.lazyRan &&
        viteResult.lazyResult === 'vite-cycle-ok-lazy' &&
        viteResult.out === 'vite-cycle-ok|vite-cycle-ok-lazy',
      viteResult.out
    )
    const viteHeroFile = savedFilePath(viteResult.heroUrl)
    check(
      "Root-relative new URL('/assets/...', import.meta.url) uses the saved local file",
      Boolean(
        viteHeroFile &&
          existsSync(viteHeroFile) &&
          readFileSync(viteHeroFile, 'utf-8').includes('data-fixture="vite-hero"')
      ),
      viteResult.heroUrl ?? String(viteResult.heroUrl)
    )
    check('Root-relative module asset loads in the page from file://', viteResult.imageLoaded)
    const viteCssFile = savedFilePath(viteResult.resolvedCssUrl)
    check(
      "import.meta.resolve('/assets/...') resolves to the saved local file",
      Boolean(
        viteCssFile &&
          existsSync(viteCssFile) &&
          readFileSync(viteCssFile, 'utf-8').includes('vite-fixture-css')
      ),
      viteResult.resolvedCssUrl ?? String(viteResult.resolvedCssUrl)
    )
    check(
      'Runtime modulepreload link insertion is suppressed offline',
      viteResult.preloadConnected === false,
      `connected=${viteResult.preloadConnected}`
    )
    check(
      'Runtime stylesheet link insertion still works offline',
      viteResult.runtimeStyleConnected === true,
      `connected=${viteResult.runtimeStyleConnected}`
    )
    check(
      'Vite-style stylesheet loads offline',
      viteResult.outColor === 'rgb(25, 118, 210)',
      viteResult.outColor
    )
    check(
      'Vite-style module page has no runtime errors',
      viteErrors.length === 0,
      viteErrors.join(' | ')
    )
    check(
      'Vite-style module page has a clean console',
      viteConsoleErrors.length === 0,
      viteConsoleErrors.join(' | ')
    )
    await vitePage.close()
  } finally {
    await browser.close()
  }

  if (failures.length > 0) {
    console.error(`\n${failures.length} offline check(s) failed: ${failures.join(', ')}`)
    process.exit(1)
  }
  console.log('  All offline checks passed.')
}

main().catch((err) => {
  console.error('offline-check failed:', err instanceof Error ? err.message : err)
  process.exit(1)
})
