import { createServer, request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startProxyRelay } from '../proxy-relay'
import { JsRenderer } from '../renderer'
import { defaultCrawlConfig } from '../types'

const chromium = await JsRenderer.findChromiumPath()
const LOGIN = `Basic ${Buffer.from('user:pass').toString('base64')}`

/** A proxy with a login that answers for every host itself. */
describe.skipIf(!chromium)('proxy with user name and password', () => {
  let proxy: Server
  let renderer: JsRenderer
  let requests: Array<{ url: string; authorization?: string }>
  let tunnels: Array<string | undefined>

  beforeEach(async () => {
    requests = []
    tunnels = []
    proxy = createServer((req, res) => {
      if (req.headers['proxy-authorization'] !== LOGIN) {
        res.writeHead(407, { 'proxy-authenticate': 'Basic realm="proxy"', 'content-type': 'text/html' })
        res.end('PROXY LOGIN NEEDED')
        return
      }
      const url = req.url ?? ''
      requests.push({ url, authorization: req.headers.authorization })
      if (url.includes('locked.test')) {
        res.writeHead(401, { 'www-authenticate': 'Basic realm="site"', 'content-type': 'text/html' })
        res.end('SITE LOGIN NEEDED')
        return
      }
      res.writeHead(200, { 'content-type': url.endsWith('.js') ? 'text/javascript' : 'text/html' })
      res.end(url.endsWith('.js') ? 'document.body.append("RENDERED")' : '<body><script src="/a.js"></script></body>')
    })
    proxy.on('connect', (req, socket) => {
      const login = req.headers['proxy-authorization']
      tunnels.push(login)
      socket.on('error', () => {})
      socket.end(
        login === LOGIN
          ? 'HTTP/1.1 502 Bad Gateway\r\n\r\n'
          : 'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="proxy"\r\nContent-Length: 0\r\n\r\n'
      )
    })
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve))
    renderer = new JsRenderer()
  })

  afterEach(async () => {
    await renderer.close()
    await new Promise((resolve) => {
      proxy.close(resolve)
      proxy.closeAllConnections()
    })
  })

  const launch = (password: string, auth?: object): Promise<void> =>
    renderer.launch(
      {
        ...defaultCrawlConfig(),
        ...(auth && { auth: auth as never }),
        proxy: {
          host: '127.0.0.1',
          port: (proxy.address() as AddressInfo).port,
          username: 'user',
          password,
          protocol: 'http'
        }
      },
      'http://site.test/'
    )

  it('renders pages, together with the login of the site', async () => {
    await launch('pass', { type: 'basic', username: 'u', password: 'p' })
    const result = await renderer.render('http://site.test/', 0)
    expect(result?.html).toContain('RENDERED')
    expect(result?.resources).toContain('http://site.test/a.js')
    expect(requests.find(({ url }) => url === 'http://site.test/')?.authorization).toBe('Basic dTpw')
  }, 40_000)

  it('never gives the proxy password to a website', async () => {
    await launch('pass')
    expect(await renderer.render('http://locked.test/', 0)).toBeNull()
    expect(requests.some(({ url }) => url.includes('locked.test'))).toBe(true)
    expect(requests.every(({ authorization }) => authorization === undefined)).toBe(true)
  }, 40_000)

  it('logs in for https pages', async () => {
    await launch('pass')
    await expect(renderer.render('https://site.test/', 0)).rejects.toThrow()
    expect(tunnels.length).toBeGreaterThan(0)
    expect(tunnels.every((login) => login === LOGIN)).toBe(true)
  }, 40_000)

  it('reports a wrong password instead of saving the error page', async () => {
    await launch('wrong')
    await expect(renderer.render('http://site.test/', 0)).rejects.toThrow('proxy rejected')
  }, 40_000)
})

describe('proxy relay', () => {
  it('passes the data of a tunnel through in both directions', async () => {
    const proxy = createServer()
    proxy.on('connect', (req, socket) => {
      socket.on('error', () => {})
      socket.write('HTTP/1.1 200 OK\r\n\r\n')
      socket.on('data', (data) => socket.write(`${req.url} ${req.headers['proxy-authorization'] === LOGIN} ${data}`))
    })
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve))
    const relay = await startProxyRelay({
      host: '127.0.0.1',
      port: (proxy.address() as AddressInfo).port,
      username: 'user',
      password: 'pass',
      protocol: 'http'
    })
    try {
      const reply = await new Promise<string>((resolve, reject) => {
        const tunnel = request({ host: '127.0.0.1', port: relay.port, method: 'CONNECT', path: 'site.test:443' })
        tunnel.on('error', reject)
        tunnel.on('connect', (_res, socket) => {
          socket.on('error', () => {})
          socket.once('data', (data) => resolve(String(data)))
          socket.write('hello')
        })
        tunnel.end()
      })
      expect(reply).toBe('site.test:443 true hello')
    } finally {
      relay.close()
      proxy.close()
    }
  })
})
