import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'

const windows: FakeWindow[] = []

class FakeWindow extends EventEmitter {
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
  async loadURL(): Promise<void> {}
  // Like Electron, destroy() emits 'closed' before it returns.
  destroy(): void {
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
