import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const here = path.dirname(fileURLToPath(import.meta.url))

const ITEMS_PAYLOAD = {
  items: [
    { id: 1, name: 'Alpha Widget', price: '19.90 EUR', category: 'tools' },
    { id: 2, name: 'Beta Gadget', price: '29.50 EUR', category: 'kitchen' },
    { id: 3, name: 'Gamma Gizmo', price: '9.99 EUR', category: 'toys' }
  ]
}

const STATS_PAYLOAD = { visits: 42, categories: 7 }

let bundlePromise = null

function getBundle() {
  if (!bundlePromise) {
    bundlePromise = build({
      entryPoints: [path.join(here, 'src/main.jsx')],
      bundle: true,
      format: 'esm',
      jsx: 'automatic',
      minify: true,
      write: false,
      define: { 'process.env.NODE_ENV': '"production"' }
    }).then((result) => result.outputFiles[0].text)
  }
  return bundlePromise
}

function sendJson(res, payload, delayMs) {
  setTimeout(() => {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(payload))
  }, delayMs)
}

export async function startFixtureServer(port = 0) {
  const [
    bundle,
    indexHtml,
    chunkHtml,
    viteHtml,
    entryJs,
    depJs,
    lazyJs,
    pixelSvg,
    viteEntryJs,
    viteLazyJs,
    viteHeroSvg,
    viteCss
  ] = await Promise.all([
    getBundle(),
    readFile(path.join(here, 'index.html'), 'utf-8'),
    readFile(path.join(here, 'chunk.html'), 'utf-8'),
    readFile(path.join(here, 'vite-cycle.html'), 'utf-8'),
    readFile(path.join(here, 'modules', 'entry.js'), 'utf-8'),
    readFile(path.join(here, 'modules', 'dep.js'), 'utf-8'),
    readFile(path.join(here, 'modules', 'lazy.js'), 'utf-8'),
    readFile(path.join(here, 'modules', 'pixel.svg'), 'utf-8'),
    readFile(path.join(here, 'assets', 'index-fixture.js'), 'utf-8'),
    readFile(path.join(here, 'assets', 'LazyPanel-fixture.js'), 'utf-8'),
    readFile(path.join(here, 'assets', 'hero.svg'), 'utf-8'),
    readFile(path.join(here, 'assets', 'lazy.css'), 'utf-8')
  ])

  const staticFiles = {
    '/modules/entry.js': { contentType: 'text/javascript; charset=utf-8', body: entryJs },
    '/modules/dep.js': { contentType: 'text/javascript; charset=utf-8', body: depJs },
    '/modules/lazy.js': { contentType: 'text/javascript; charset=utf-8', body: lazyJs },
    '/modules/pixel.svg': { contentType: 'image/svg+xml', body: pixelSvg },
    '/assets/index-fixture.js': { contentType: 'text/javascript; charset=utf-8', body: viteEntryJs },
    '/assets/LazyPanel-fixture.js': { contentType: 'text/javascript; charset=utf-8', body: viteLazyJs },
    '/assets/hero.svg': { contentType: 'image/svg+xml', body: viteHeroSvg },
    '/assets/lazy.css': { contentType: 'text/css; charset=utf-8', body: viteCss }
  }

  const server = createServer((req, res) => {
    const pathname = new URL(req.url || '/', 'http://localhost').pathname

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405)
      res.end('Method not allowed')
      return
    }

    if (pathname === '/api/items') {
      sendJson(res, ITEMS_PAYLOAD, 200)
      return
    }
    if (pathname === '/api/stats') {
      sendJson(res, STATS_PAYLOAD, 120)
      return
    }
    if (pathname === '/app.js') {
      res.writeHead(200, {
        'content-type': 'text/javascript; charset=utf-8',
        'cache-control': 'no-store'
      })
      res.end(bundle)
      return
    }
    if (pathname === '/chunk.html') {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store'
      })
      res.end(chunkHtml)
      return
    }
    if (pathname === '/vite-cycle.html') {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store'
      })
      res.end(viteHtml)
      return
    }
    if (Object.prototype.hasOwnProperty.call(staticFiles, pathname)) {
      const file = staticFiles[pathname]
      res.writeHead(200, {
        'content-type': file.contentType,
        'cache-control': 'no-store'
      })
      res.end(file.body)
      return
    }
    if (pathname === '/robots.txt') {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('User-agent: *\nAllow: /\n')
      return
    }
    if (pathname === '/favicon.ico') {
      res.writeHead(204)
      res.end()
      return
    }

    // Any other path with a file extension is a missing static asset.
    if (path.extname(pathname)) {
      res.writeHead(404)
      res.end('Not found')
      return
    }

    // Single-page app fallback: every client-side route gets the same shell.
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store'
    })
    res.end(indexHtml)
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })

  const address = server.address()
  const actualPort = typeof address === 'object' && address ? address.port : port
  return { server, port: actualPort, url: `http://127.0.0.1:${actualPort}` }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const port = Number(process.env.PORT || 4173)
  const { url } = await startFixtureServer(port)
  console.log(`React SPA fixture running at ${url}`)
}
