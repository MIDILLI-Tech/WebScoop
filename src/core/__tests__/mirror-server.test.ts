import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { request } from 'node:http'
import { dirname, join } from 'node:path'
import {
  createMirrorServerRegistry,
  resolveMirrorSite,
  startMirrorServer,
  toRootRelativeLinks,
  type MirrorServer
} from '../mirror-server'
import { urlToFilePath } from '../url-rewriter'

const dirs: string[] = []
const servers: MirrorServer[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'webscoop-mirror-'))
  dirs.push(dir)
  return dir
}

function write(filePath: string, content: string): void {
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, content)
}

function requestStatus(url: URL, headers: Record<string, string>): Promise<number> {
  return new Promise((resolveStatus, reject) => {
    const req = request(url, { method: 'GET', headers }, (res) => {
      res.resume()
      res.on('end', () => resolveStatus(res.statusCode ?? 0))
    })
    req.on('error', reject)
    req.end()
  })
}

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('resolveMirrorSite', () => {
  it('uses the host folder as root and the start path as entry', async () => {
    const outputDir = makeTempDir()
    const root = join(outputDir, 'example.com')
    write(join(root, 'help', 'index.html'), '<h1>Home</h1>')

    const site = await resolveMirrorSite(outputDir, 'https://example.com/help/')

    expect(site).not.toBeNull()
    expect(site!.rootDir).toBe(root)
    expect(site!.entryPath).toBe('/help/')
    expect(site!.entryFile).toBe(join(root, 'help', 'index.html'))
  })

  it('falls back to the shallowest saved index page', async () => {
    const outputDir = makeTempDir()
    const root = join(outputDir, 'example.com')
    write(join(root, 'index.html'), '<h1>Root</h1>')

    const site = await resolveMirrorSite(outputDir, 'https://example.com/docs/')

    expect(site).not.toBeNull()
    expect(site!.rootDir).toBe(root)
    expect(site!.entryPath).toBe('/')
    expect(site!.entryFile).toBe(join(root, 'index.html'))
  })

  it('returns null for unsupported URLs or missing output folders', async () => {
    const outputDir = makeTempDir()
    await expect(resolveMirrorSite(outputDir, 'ftp://example.com/file')).resolves.toBeNull()
    await expect(resolveMirrorSite(join(outputDir, 'missing'), 'https://example.com/')).resolves.toBeNull()
  })
})

describe('startMirrorServer', () => {
  it('serves a VitePress-style subdirectory mirror from the host root', async () => {
    const outputDir = makeTempDir()
    const root = join(outputDir, 'example.com')
    write(join(root, 'help', 'index.html'), '<h1>Home</h1>')
    write(join(root, 'help', 'getting-started.html'), '<h1>Guide</h1>')
    write(join(root, 'help', 'assets', 'app.js'), 'export const ok = true')

    const site = await resolveMirrorSite(outputDir, 'https://example.com/help/')
    const server = await startMirrorServer(site!)
    servers.push(server)

    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/help\/$/)

    const home = await fetch(server.url)
    expect(home.status).toBe(200)
    expect(home.headers.get('content-type')).toContain('text/html')
    expect(await home.text()).toBe('<h1>Home</h1>')

    // Root-relative assets (the VitePress base /help/) map to saved files.
    const script = await fetch(new URL('/help/assets/app.js', server.url))
    expect(script.status).toBe(200)
    expect(script.headers.get('content-type')).toContain('javascript')
    expect(await script.text()).toBe('export const ok = true')

    // Direct .html links and clean URLs both resolve.
    const guide = await fetch(new URL('/help/getting-started.html', server.url))
    expect(await guide.text()).toBe('<h1>Guide</h1>')
    const clean = await fetch(new URL('/help/getting-started', server.url))
    expect(clean.status).toBe(200)
    expect(await clean.text()).toBe('<h1>Guide</h1>')
  })

  it('redirects a directory URL without a trailing slash', async () => {
    const outputDir = makeTempDir()
    const root = join(outputDir, 'example.com')
    write(join(root, 'docs', 'index.html'), '<h1>Docs</h1>')

    const site = await resolveMirrorSite(outputDir, 'https://example.com/docs/')
    const server = await startMirrorServer(site!)
    servers.push(server)

    const response = await fetch(new URL('/docs', server.url), { redirect: 'manual' })
    expect(response.status).toBe(301)
    expect(response.headers.get('location')).toBe('/docs/')
  })

  it('serves links that survive a client-side router changing the address', async () => {
    const outputDir = makeTempDir()
    const root = join(outputDir, 'example.com')
    const saved = '<a href="../setup/index.html#cli">Setup</a><img src="./a%20b.png"><a href="#x">x</a>'
    write(join(root, 'guide', 'intro', 'index.html'), saved)

    const site = await resolveMirrorSite(outputDir, 'https://example.com/guide/intro')
    expect(site?.entryPath).toBe('/guide/intro/')
    const server = await startMirrorServer(site!)
    servers.push(server)

    const response = await fetch(server.url)
    const html = await response.text()
    expect(html).toBe(
      '<a href="/guide/setup/index.html#cli">Setup</a><img src="/guide/intro/a%20b.png"><a href="#x">x</a>'
    )
    expect(response.headers.get('content-length')).toBe(String(Buffer.byteLength(html)))
  })

  it('converts srcset entries and leaves other links alone', () => {
    expect(
      toRootRelativeLinks(
        '<img srcset="./a.png 1x, ../b.png 2x"><a href="https://x.org/">x</a><a href="/y">y</a>',
        '/docs/p/index.html'
      )
    ).toBe('<img srcset="/docs/p/a.png 1x, /docs/b.png 2x"><a href="https://x.org/">x</a><a href="/y">y</a>')
  })

  it('serves a query-string start page through its hashed local file', async () => {
    const outputDir = makeTempDir()
    const startFile = join(outputDir, urlToFilePath('https://example.com/search?q=a'))
    write(startFile, '<h1>Search</h1>')

    const site = await resolveMirrorSite(outputDir, 'https://example.com/search?q=a')
    expect(site?.entryPath).toBe('/search?q=a')

    const server = await startMirrorServer(site!)
    servers.push(server)

    const response = await fetch(server.url)
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('<h1>Search</h1>')
  })

  it('blocks path traversal and returns 404 for missing files', async () => {
    const outputDir = makeTempDir()
    const root = join(outputDir, 'example.com')
    write(join(root, 'index.html'), '<h1>Home</h1>')
    write(join(outputDir, 'secret.txt'), 'top secret')

    const site = await resolveMirrorSite(outputDir, 'https://example.com/')
    const server = await startMirrorServer(site!)
    servers.push(server)

    const traversal = await fetch(new URL('/..%2f..%2fsecret.txt', server.url))
    expect(traversal.status).toBe(403)
    expect(await traversal.text()).not.toContain('top secret')

    const missing = await fetch(new URL('/missing.js', server.url))
    expect(missing.status).toBe(404)

    // DNS-rebinding / foreign Host headers are rejected.
    expect(await requestStatus(new URL('/index.html', server.url), { Host: 'evil.example' })).toBe(403)

    const post = await fetch(new URL('/index.html', server.url), { method: 'POST' })
    expect(post.status).toBe(405)
  })

  it('supports HEAD and byte-range requests', async () => {
    const outputDir = makeTempDir()
    const root = join(outputDir, 'example.com')
    write(join(root, 'index.html'), '<h1>Home</h1>')
    write(join(root, 'app.js'), 'export const ok = true')

    const site = await resolveMirrorSite(outputDir, 'https://example.com/')
    const server = await startMirrorServer(site!)
    servers.push(server)

    const head = await fetch(new URL('/app.js', server.url), { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(head.headers.get('content-length')).toBe('22')
    expect(await head.text()).toBe('')

    const partial = await fetch(new URL('/app.js', server.url), {
      headers: { Range: 'bytes=1-3' }
    })
    expect(partial.status).toBe(206)
    expect(partial.headers.get('content-range')).toBe('bytes 1-3/22')
    expect(await partial.text()).toBe('xpo')
  })
})

describe('MirrorServerRegistry', () => {
  it('closes the open server for a deleted project and frees its port', async () => {
    const outputDir = makeTempDir()
    const root = join(outputDir, 'example.com')
    write(join(root, 'index.html'), '<h1>Home</h1>')
    const site = (await resolveMirrorSite(outputDir, 'https://example.com/'))!
    const registry = createMirrorServerRegistry()

    const server = await registry.open('p1', site)
    expect(registry.size()).toBe(1)
    const port = server.port
    expect((await fetch(`http://127.0.0.1:${port}/index.html`)).status).toBe(200)

    await registry.closeProjects({ projectId: 'p1' })
    expect(registry.size()).toBe(0)
    await expect(fetch(`http://127.0.0.1:${port}/index.html`)).rejects.toThrow()
  })

  it('replaces the server when a project points at a different folder', async () => {
    const dirA = makeTempDir()
    const dirB = makeTempDir()
    write(join(dirA, 'example.com', 'index.html'), '<h1>Folder A</h1>')
    write(join(dirB, 'example.com', 'index.html'), '<h1>Folder B</h1>')
    const siteA = (await resolveMirrorSite(dirA, 'https://example.com/'))!
    const siteB = (await resolveMirrorSite(dirB, 'https://example.com/'))!
    const registry = createMirrorServerRegistry()

    const first = await registry.open('p1', siteA)
    const firstPort = first.port
    expect(await (await fetch(`http://127.0.0.1:${firstPort}/index.html`)).text()).toContain('Folder A')

    const second = await registry.open('p1', siteB)
    expect(registry.size()).toBe(1)
    expect(await (await fetch(`http://127.0.0.1:${second.port}/index.html`)).text()).toContain('Folder B')
    await expect(fetch(`http://127.0.0.1:${firstPort}/index.html`)).rejects.toThrow()

    // Same folder again: the live server is reused, not restarted.
    const again = await registry.open('p1', siteB)
    expect(again).toBe(second)
  })

  it('prunes servers whose projects no longer exist but keeps the others', async () => {
    const dir = makeTempDir()
    write(join(dir, 'example.com', 'index.html'), '<h1>Home</h1>')
    const site = (await resolveMirrorSite(dir, 'https://example.com/'))!
    const registry = createMirrorServerRegistry()

    const kept = await registry.open('kept', site)
    const gone = await registry.open('gone', site)
    await registry.closeProjects({ alive: ['kept'] })

    expect(registry.size()).toBe(1)
    expect((await fetch(`http://127.0.0.1:${kept.port}/index.html`)).status).toBe(200)
    await expect(fetch(`http://127.0.0.1:${gone.port}/index.html`)).rejects.toThrow()

    await registry.closeAll()
    expect(registry.size()).toBe(0)
  })

  it('reuses one server for concurrent opens of the same project', async () => {
    const dir = makeTempDir()
    write(join(dir, 'example.com', 'index.html'), '<h1>Home</h1>')
    const site = (await resolveMirrorSite(dir, 'https://example.com/'))!
    const registry = createMirrorServerRegistry()

    const [a, b, c] = await Promise.all([
      registry.open('p1', site),
      registry.open('p1', site),
      registry.open('p1', site)
    ])
    expect(b).toBe(a)
    expect(c).toBe(a)
    expect(registry.size()).toBe(1)
    await registry.closeAll()
  })
})

describe('files of other hosts', () => {
  it('serves them from their folder next to the site', async () => {
    const outputDir = join(makeTempDir(), 'mirror')
    const page = (link: string): string => `<a href="${link}">x</a>`
    write(join(outputDir, 'example.com', 'docs', 'index.html'), page('../../cdn.test/s.css'))
    write(join(outputDir, 'example.com', 'own.test', 'a.txt'), 'site')
    write(join(outputDir, 'own.test', 'a.txt'), 'other')
    write(join(outputDir, 'cdn.test', 's.css'), 'css')
    write(join(outputDir, 'cdn.test', 'sub', 'index.html'), page('../../example.com/docs/index.html'))
    write(join(outputDir, 'state.json'), 'private')
    write(join(dirname(outputDir), 'webscoop-outside.txt'), 'outside')
    const server = await startMirrorServer((await resolveMirrorSite(outputDir, 'https://example.com/docs/'))!)
    servers.push(server)
    const get = async (path: string): Promise<string> => {
      const res = await fetch(new URL(path, server.url))
      return res.ok ? res.text() : String(res.status)
    }
    const linkIn = (html: string): string => /href="([^"]*)"/.exec(html)![1]

    expect(await get(linkIn(await get('/docs/')))).toBe('css')
    expect(linkIn(await get(linkIn(await get('/cdn.test/sub/'))))).toContain('cdn.test/s.css')
    expect(await get('/own.test/a.txt')).toBe('site')
    expect(await get('/state.json')).toBe('404')
    expect(await get('/..%5cwebscoop-outside.txt')).not.toBe('outside')
    expect(await get('/cdn.test/..%2f..%2fwebscoop-outside.txt')).not.toBe('outside')
  })
})

it('converts lazy images, objects and styles as well', () => {
  const page = '/docs/intro/index.html'
  expect(toRootRelativeLinks('<img data-src="../a.png" data-srcset="../b.png 2x">', page)).toBe(
    '<img data-src="/docs/a.png" data-srcset="/docs/b.png 2x">'
  )
  expect(toRootRelativeLinks('<object type="x" data="../c.svg"></object>', page)).toContain('data="/docs/c.svg"')
  expect(toRootRelativeLinks('<link imagesrcset="../d.png 1x"><div data-bg="./e.png">', page)).toBe(
    '<link imagesrcset="/docs/d.png 1x"><div data-bg="/docs/intro/e.png">'
  )
  expect(toRootRelativeLinks('<p style="background:url(&quot;../f.png&quot;)"><style>p{b:url(./g.png)}</style>', page)).toBe(
    '<p style="background:url(&quot;/docs/f.png&quot;)"><style>p{b:url(/docs/intro/g.png)}</style>'
  )
})

it('leaves page text and inline script code unchanged', () => {
  const page = '/docs/intro/index.html'
  const html =
    '<p>Use background:url(../a.png) and src="../x.png" in text</p>' +
    '<pre><code>url(./code.png) &lt;img src="../pic.png"&gt;</code></pre>' +
    '<script>const css = "url(../b.png)"; const tag = \'<img src="../c.png">\';</script>' +
    '<script src="../app.js"></script>' +
    '<textarea><img src="../field.png"></textarea>' +
    '<style>p{background:url(../style.png)}</style>'
  const out = toRootRelativeLinks(html, page)
  expect(out).toContain('<p>Use background:url(../a.png) and src="../x.png" in text</p>')
  expect(out).toContain('<pre><code>url(./code.png) &lt;img src="../pic.png"&gt;</code></pre>')
  expect(out).toContain('<script>const css = "url(../b.png)"; const tag = \'<img src="../c.png">\';</script>')
  expect(out).toContain('<script src="/docs/app.js"></script>')
  expect(out).toContain('<textarea><img src="../field.png"></textarea>')
  expect(out).toContain('<style>p{background:url(/docs/style.png)}</style>')
})

it('serves newly supported media and document formats with their MIME types', async () => {
  const outputDir = makeTempDir()
  const root = join(outputDir, 'example.com')
  write(join(root, 'index.html'), '<h1>Home</h1>')
  const files: Record<string, string> = {
    'clip.mov': 'video/quicktime',
    'sound.aac': 'audio/aac',
    'anim.apng': 'image/apng',
    'photo.tif': 'image/tiff',
    'photo.tiff': 'image/tiff',
    'doc.odt': 'application/vnd.oasis.opendocument.text',
    'voice.weba': 'audio/webm',
    'doc.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  }
  for (const name of Object.keys(files)) write(join(root, name), name)
  const server = await startMirrorServer((await resolveMirrorSite(outputDir, 'https://example.com/'))!)
  servers.push(server)
  for (const [name, type] of Object.entries(files)) {
    const response = await fetch(new URL(`/${name}`, server.url))
    expect(response.headers.get('content-type')).toBe(type)
    await response.text()
  }
})
