import { BrowserWindow } from 'electron'
import type { ProxyConfig } from './types'

export interface LoginWindowTexts {
  title: string
  done: string
}

/**
 * Opens a mini browser window for the user to log in.
 * Returns the cookies of the site at `siteUrl` after the login; the login page
 * itself may be on another host. Connects through `proxy` when one is given.
 */
export async function captureAuthCookies(
  loginUrl: string,
  siteUrl = loginUrl,
  proxy?: ProxyConfig,
  texts: LoginWindowTexts = { title: 'Log in to website', done: 'Done — I have logged in' }
): Promise<string> {
  return new Promise((resolve, reject) => {
    const authWindow = new BrowserWindow({
      width: 900,
      height: 700,
      title: `${texts.title} — WebScoop`,
      webPreferences: {
        partition: 'persist:auth-session',
        nodeIntegration: false,
        contextIsolation: true
      }
    })

    authWindow.setMenuBarVisibility(false)

    // When user closes window without completing, resolve with no cookies
    authWindow.on('closed', async () => {
      resolve('')
    })

    if (proxy?.username) {
      authWindow.webContents.on('login', (event, _details, authInfo, callback) => {
        if (!authInfo.isProxy) return
        event.preventDefault()
        callback(proxy.username, proxy.password)
      })
    }

    const load = async (): Promise<void> => {
      const { session } = authWindow.webContents
      // The session outlives the window, so an earlier proxy is reset as well.
      await session.setProxy(
        proxy
          ? { proxyRules: `${proxy.protocol}://${proxy.host}:${proxy.port}` }
          : { mode: 'system' }
      )
      await session.closeAllConnections()
      if (!authWindow.isDestroyed()) await authWindow.loadURL(loginUrl)
    }

    // Load the login URL
    load().catch((err) => {
      // Login pages often redirect before they finish loading; that is no error
      if (err?.code === 'ERR_ABORTED') return
      reject(err)
      if (!authWindow.isDestroyed()) authWindow.destroy()
    })

    // Add a toolbar with "I'm done logging in" button via preload
    authWindow.webContents.on('did-finish-load', () => {
      authWindow.webContents.executeJavaScript(`
        (function() {
          if (document.getElementById('__webscoop_auth_bar')) return;
          const bar = document.createElement('div');
          bar.id = '__webscoop_auth_bar';
          bar.style.cssText = 'position:fixed;bottom:0;left:0;right:0;z-index:999999;' +
            'background:#1565C0;padding:12px;text-align:center;font-family:system-ui;';
          const btn = document.createElement('button');
          btn.textContent = ${JSON.stringify(`${texts.done} ✓`)};
          btn.style.cssText = 'background:#fff;color:#1565C0;border:none;padding:10px 32px;' +
            'border-radius:6px;font-size:15px;font-weight:600;cursor:pointer;';
          btn.onclick = function() {
            document.title = '__WEBSCOOP_AUTH_DONE__';
          };
          bar.appendChild(btn);
          document.body.appendChild(bar);
        })();
      `).catch(() => {})
    })

    // Watch for the "done" signal
    authWindow.webContents.on('page-title-updated', async (_event, title) => {
      if (title === '__WEBSCOOP_AUTH_DONE__') {
        try {
          const session = authWindow.webContents.session
          const allCookies = await session.cookies.get({})
          // Keep only cookies that belong to the crawled site (or its parent/
          // child domains). Never forward sessions of the login page or an SSO
          // provider (Google, Facebook, ...) on another host to it.
          let targetHost = ''
          try {
            targetHost = new URL(URL.canParse(siteUrl) ? siteUrl : loginUrl).hostname.toLowerCase()
          } catch { /* keep all cookies if URL is unparseable */ }
          const relevant = targetHost
            ? allCookies.filter((c) => {
                const d = (c.domain || '').replace(/^\./, '').toLowerCase()
                if (!d) return false
                return (
                  d === targetHost ||
                  targetHost.endsWith('.' + d) ||
                  d.endsWith('.' + targetHost)
                )
              })
            : allCookies
          const cookieStr = relevant
            .map((c) => `${c.name}=${c.value}`)
            .join('; ')
          // Settle first: destroy() fires 'closed', which resolves with ''.
          resolve(cookieStr)
        } catch (err) {
          reject(err)
        } finally {
          authWindow.destroy()
        }
      }
    })
  })
}
