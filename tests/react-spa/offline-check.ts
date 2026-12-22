/**
 * Opens the saved SPA page via file:// in headless Chromium and checks that the
 * injected AJAX bridge answers fetch()/XMLHttpRequest calls offline.
 *
 * Chromium is launched with --no-sandbox because this is a local test harness
 * for fixture files; the app itself keeps the sandbox on by default.
 */
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import puppeteer from 'puppeteer-core'
import { JsRenderer } from '../../src/core/renderer'

async function main(): Promise<void> {
  const pageFile = process.argv[2]
  if (!pageFile) {
    console.error('Usage: tsx tests/react-spa/offline-check.ts <saved index.html>')
    process.exit(1)
  }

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

  const browser = await puppeteer.launch({
    executablePath: chromiumPath,
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
  })

  try {
    const page = await browser.newPage()
    const pageErrors: string[] = []
    page.on('pageerror', (err) => pageErrors.push(err instanceof Error ? err.message : String(err)))

    const fileUrl = pathToFileURL(resolve(pageFile)).href
    await page.goto(fileUrl, { waitUntil: 'load' })
    await page
      .waitForFunction(
        () =>
          (document.body.textContent || '').includes('Alpha Widget') ||
          (document.body.textContent || '').includes('Error:'),
        { timeout: 15_000 }
      )
      .catch(() => {})

    const result = await page.evaluate(async () => {
      const text = document.body.textContent || ''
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
        bridge: Boolean((window as unknown as { __webscoopAjaxBridge?: unknown }).__webscoopAjaxBridge),
        fetchedNames: ((fetchJson.items || []) as Array<{ name: string }>).map((item) => item.name),
        xhrVisits: xhrJson.visits
      }
    })

    check(
      'Saved page contains the fetched data in its prerendered DOM',
      result.text.includes('Alpha Widget') && result.text.includes('Beta Gadget')
    )
    check('Saved page shows no fetch error', !result.text.includes('Error:'))
    check(
      'Offline fetch("/api/items") is answered by the bridge',
      result.bridge && result.fetchedNames.includes('Alpha Widget')
    )
    check('Offline XMLHttpRequest("/api/stats") is answered by the bridge', result.xhrVisits === 42)
    if (pageErrors.length > 0) console.log(`  Page errors: ${pageErrors.join(' | ')}`)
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
