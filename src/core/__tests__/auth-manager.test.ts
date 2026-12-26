import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'

const windows: FakeWindow[] = []
let loadError = ''

class FakeWindow extends EventEmitter {
  destroyed = false
  webContents = Object.assign(new EventEmitter(), {
    executeJavaScript: async () => undefined,
    session: {
      cookies: {
        get: async () => [
          { name: 'sid', value: 'abc', domain: 'example.com' },
          { name: 'other', value: 'x', domain: 'login-provider.com' }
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
