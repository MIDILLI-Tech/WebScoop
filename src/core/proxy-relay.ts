import * as http from 'node:http'
import * as https from 'node:https'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import type { ProxyConfig } from './types'

export interface ProxyRelay {
  port: number
  close(): void
}

/**
 * Chromium takes no user name or password for a proxy. This relay listens on
 * this computer only, adds the login and passes everything on to the real
 * proxy, so the password is never sent to a website.
 */
export async function startProxyRelay(proxy: ProxyConfig): Promise<ProxyRelay> {
  const secure = proxy.protocol === 'https'
  const client = secure ? https : http
  const agent = new client.Agent({ keepAlive: true })
  const login = Buffer.from(`${proxy.username ?? ''}:${proxy.password ?? ''}`).toString('base64')
  const upstream = { host: proxy.host, port: proxy.port }
  const authorization = { 'proxy-authorization': `Basic ${login}` }
  const sockets = new Set<Duplex>()

  const track = (socket: Duplex): void => {
    sockets.add(socket)
    socket.on('error', () => socket.destroy())
    socket.on('close', () => sockets.delete(socket))
  }

  // http:// pages: the browser sends the full address to the proxy
  const server = http.createServer((req, res) => {
    const { 'proxy-connection': _hop, ...headers } = req.headers
    const forward = client.request(
      { ...upstream, agent, method: req.method, path: req.url, headers: { ...headers, ...authorization } },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers)
        answer.on('error', () => res.destroy())
        answer.pipe(res)
      }
    )
    forward.on('error', () => {
      if (!res.headersSent) res.writeHead(502)
      res.end()
    })
    res.on('close', () => forward.destroy())
    req.pipe(forward)
  })

  // https:// pages: the proxy opens a tunnel that it cannot look into
  server.on('connect', (req, socket, head) => {
    track(socket)
    const refuse = (status: string): void => {
      socket.end(`HTTP/1.1 ${status}\r\nContent-Length: 0\r\n\r\n`)
    }
    const tunnel = client.request({
      ...upstream,
      method: 'CONNECT',
      path: req.url,
      headers: { host: req.url, ...authorization }
    })
    tunnel.on('error', () => refuse('502 Bad Gateway'))
    tunnel.on('connect', (answer, remote, remoteHead) => {
      track(remote)
      if (answer.statusCode !== 200) {
        remote.destroy()
        refuse(`${answer.statusCode} ${answer.statusMessage}`)
        return
      }
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (remoteHead.length > 0) socket.write(remoteHead)
      if (head.length > 0) remote.write(head)
      socket.on('close', () => remote.destroy())
      remote.on('close', () => socket.destroy())
      remote.pipe(socket)
      socket.pipe(remote)
    })
    tunnel.end()
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })

  return {
    port: (server.address() as AddressInfo).port,
    close: () => {
      for (const socket of sockets) socket.destroy()
      agent.destroy()
      server.close()
      server.closeAllConnections()
    }
  }
}
