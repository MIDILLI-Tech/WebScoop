import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'

const windows: FakeWindow[] = []
let loadError = ''

class FakeWindow extends EventEmitter {
  destroyed = false
  webContents = Object.assign(new EventEmitter(), {
    executeJavaScript: vi.fn(async (_code: string) => undefined),
    session: {
      setProxy: vi.fn(async () => {}),
      closeAllConnections: async () => {},
      cookies: {
        get: async () => [
          { name: 'sid', value: 'abc', domain: 'example.com' },
          { name: 'other', value: 'x', domain: 'login-provider.com' },
          { name: 'account', value: 'y', domain: 'accounts.example.org' },
          { name: 'shop', value: 'z', domain: 'www.example.org' },
          { name: 'all', value: 'w', domain: '.example.org' }
        ]
      }
    }
  })
  constructor() {
    super()
    windows.push(this)
  }
  setMenuBarVisibility(): void {}
  async loadURL(): Promise<void> {
    if (loadError) throw Object.assign(new Error(loadError), { code: loadError })
  }
  isDestroyed(): boolean {
    return this.destroyed
  }
  // Like Electron, destroy() emits 'closed' before it returns.
  destroy(): void {
    this.destroyed = true
    this.emit('closed')
  }
}

vi.mock('electron', () => ({ BrowserWindow: FakeWindow }))

it('returns the site cookies when the user confirms the login', async () => {
  const { captureAuthCookies } = await import('../auth-manager')
  const result = captureAuthCookies('https://example.com/login')
  windows[0].webContents.emit('page-title-updated', {}, '__WEBSCOOP_AUTH_DONE__')
  expect(await result).toBe('sid=abc')
})

it('returns nothing when the window is closed without confirming', async () => {
  const { captureAuthCookies } = await import('../auth-manager')
  const result = captureAuthCookies('https://example.com/login')
  windows[1].emit('closed')
  expect(await result).toBe('')
})

it('goes on when the login page redirects while it loads', async () => {
  loadError = 'ERR_ABORTED'
  const { captureAuthCookies } = await import('../auth-manager')
  const result = captureAuthCookies('https://example.com/login')
  await new Promise((resolve) => setTimeout(resolve, 5))
  windows[2].webContents.emit('page-title-updated', {}, '__WEBSCOOP_AUTH_DONE__')
  expect(await result).toBe('sid=abc')
})

it('closes the window when the page cannot be loaded', async () => {
  loadError = 'ERR_NAME_NOT_RESOLVED'
  const { captureAuthCookies } = await import('../auth-manager')
  await expect(captureAuthCookies('https://example.com/login')).rejects.toThrow(loadError)
  expect(windows[3].destroyed).toBe(true)
})

it('returns the cookies of the site when the login page is on another host', async () => {
  loadError = ''
  const { captureAuthCookies } = await import('../auth-manager')
  const result = captureAuthCookies('https://accounts.example.org/login', 'https://www.example.org/')
  windows.at(-1)!.webContents.emit('page-title-updated', {}, '__WEBSCOOP_AUTH_DONE__')
  expect(await result).toBe('shop=z; all=w')
})

it('connects through the proxy and logs in to it, but not to websites', async () => {
  const { captureAuthCookies } = await import('../auth-manager')
  const proxy = { host: 'proxy.test', port: 3128, protocol: 'http' as const, username: 'u', password: 'p' }
  const result = captureAuthCookies('https://example.com/login', undefined, proxy)
  const { webContents } = windows.at(-1)!
  expect(webContents.session.setProxy).toHaveBeenCalledWith({ proxyRules: 'http://proxy.test:3128' })

  const answer = vi.fn()
  const event = { preventDefault: vi.fn() }
  webContents.emit('login', event, {}, { isProxy: false }, answer)
  expect(answer).not.toHaveBeenCalled()
  webContents.emit('login', event, {}, { isProxy: true }, answer)
  expect(answer).toHaveBeenCalledWith('u', 'p')
  windows.at(-1)!.emit('closed')
  await result
})

it('names the button in the language of the app', async () => {
  const { captureAuthCookies } = await import('../auth-manager')
  const texts = { title: 'Giriş', done: 'Tamamlandı "x"' }
  const result = captureAuthCookies('https://example.com/login', undefined, undefined, texts)
  const { webContents } = windows.at(-1)!
  webContents.emit('did-finish-load')
  expect(webContents.executeJavaScript.mock.calls[0][0]).toContain('btn.textContent = "Tamamlandı \\"x\\" ✓";')
  windows.at(-1)!.emit('closed')
  await result
})
