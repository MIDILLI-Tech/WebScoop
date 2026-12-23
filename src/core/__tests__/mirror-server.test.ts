import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { request } from 'node:http'
import { dirname, join } from 'node:path'
import { resolveMirrorSite, startMirrorServer, type MirrorServer } from '../mirror-server'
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
