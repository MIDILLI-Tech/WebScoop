import { ipcMain, app, Notification, type BrowserWindow } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { StateManager } from '../../core/state-manager'
import { Crawler, type WarcExportResult } from '../../core/crawler'
import { freeOutputDir } from '../../core/output-dir'
import { captureAuthCookies } from '../../core/auth-manager'
import type { CrawlProject } from '../../core/types'
import { mainT } from '../i18n'
import { proxyFromSettings } from '../proxy'
import { crawlFraction, taskbarProgress } from '../tray'

export interface CrawlHandlerCallbacks {
  /** Immediate refresh for start/pause/resume/cancel/completion. */
  onStateChange?: () => void
  /** Throttled progress signal (stats updates) for tray tooltip percent. */
  onProgress?: () => void
}

export interface CrawlHandlerApi {
  launchCrawl: (
    projectId: string
  ) => Promise<{ success: boolean; outputDir?: string; project?: CrawlProject }>
  getActiveStates: () => Array<{ projectId: string; paused: boolean; percent: number }>
  /** Cancel a running crawl and wait until it wrote its last file. */
  stopCrawl: (projectId: string) => Promise<void>
  /** Stop every running crawl and wait for it. Paused ones keep their status for the next start. */
  stopRunning: () => Promise<void>
  getPendingCount: () => number
  startPending: () => Promise<number>
  pauseAll: () => number
}

export function registerCrawlHandlers(
  stateManager: StateManager,
  getMainWindow: () => BrowserWindow | null,
  callbacks: CrawlHandlerCallbacks = {}
): CrawlHandlerApi {
  const activeCrawlers = new Map<string, Crawler>()
  const activeRuns = new Map<string, Promise<void>>()
  const notifyStateChange = (): void => {
    updateTaskbarProgress()
    callbacks.onStateChange?.()
  }

  /** Mirror crawl progress on the taskbar/dock icon. */
  function updateTaskbarProgress(): void {
    const progress = taskbarProgress(getActiveStates())
    getMainWindow()?.setProgressBar(progress?.value || -1, {
      mode: progress?.paused ? 'paused' : 'normal'
    })
  }

  /** App icon for notifications in both dev (app path) and packaged (asar unpack) builds. */
  function getNotificationIcon(): string | undefined {
    const candidates = [
      join(app.getAppPath(), 'resources', 'icon.png'),
      join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'icon.png'),
      join(process.resourcesPath, 'icon.png')
    ]
    return candidates.find((candidate) => existsSync(candidate))
  }

  /**
   * Completion notification text. When a WARC archive was written, its full
   * path is appended on its own line so it is easy to find and copy.
   */
  function buildCompletionBody(
    lang: string,
    projectName: string,
    warc?: WarcExportResult | null
  ): string {
    let body = mainT(lang, 'notifications.downloadComplete', { project: projectName })
    if (warc?.status === 'saved') {
      body += `\n${mainT(lang, 'warc.warcSaved')}: ${warc.path}`
    } else if (warc?.status === 'failed' && warc.path) {
      body += `\n${mainT(lang, 'warc.warcFailed')}: ${warc.path}`
    }
    return body
  }

  /** OS notification when a crawl finishes while the user isn't watching. */
  function notifyComplete(projectId: string, warc?: WarcExportResult | null): void {
    const win = getMainWindow()
    if (win && win.isFocused() && win.isVisible()) return
    const project = stateManager.getProject(projectId)
    const lang = stateManager.getAppSettings().language
    const icon = getNotificationIcon()
    const notification = new Notification({
      title: 'WebScoop',
      body:
        project?.status === 'error'
          ? mainT(lang, 'notifications.downloadFailed', { project: project.name })
          : buildCompletionBody(lang, project?.name || projectId, warc),
      ...(icon ? { icon } : {})
    })
    notification.on('click', () => {
      const w = getMainWindow()
      if (w) {
        if (w.isMinimized()) w.restore()
        w.show()
        w.focus()
      }
    })
    notification.show()
  }

  async function launchCrawl(
    projectId: string
  ): Promise<{ success: boolean; outputDir?: string; project?: CrawlProject }> {
    let project = stateManager.getProject(projectId)
    if (!project) throw new Error(`Project not found: ${projectId}`)

    // Validate URL
    if (!project.url) throw new Error('Project URL is empty')
    try {
      const parsed = new URL(project.url)
      if (!['http:', 'https:'].includes(parsed.protocol)) {
        throw new Error('Only http and https URLs are supported')
      }
    } catch (e: any) {
      throw new Error(`Invalid URL: ${e.message}`, { cause: e })
    }

    // Check if already running
    if (activeCrawlers.has(projectId)) {
      throw new Error('Crawl is already running for this project')
    }

    const appSettings = stateManager.getAppSettings()

    // Auto-generate outputDir if empty
    if (!project.outputDir) {
      const sanitized = (project.name || 'project').replace(/[<>:"/\\|?*]/g, '_').replace(/\s+/g, '_').replace(/\.+$/, '_').toLowerCase().replace(/i\u0307/g, 'i')
      const outputDir = freeOutputDir(
        join(appSettings.defaultOutputDir || app.getPath('downloads'), sanitized),
        stateManager.getAllProjects()
      )
      stateManager.updateProject(projectId, { outputDir })
      project = { ...project, outputDir }
    }

    // Apply global app-settings overrides: saved Chromium path, sandbox opt-out and proxy
    const config = { ...project.config }
    if (appSettings.chromiumPath) {
      config.chromiumPath = appSettings.chromiumPath
    }
    config.chromiumNoSandbox = appSettings.chromiumNoSandbox === true
    if (appSettings.proxyEnabled) {
      const proxy = proxyFromSettings(appSettings)
      if (!proxy) {
        // Downloading without it would show the user's own address to the site.
        const message = mainT(appSettings.language, 'settings.proxyIncomplete')
        const entry = { level: 'error' as const, message, timestamp: new Date().toISOString() }
        stateManager.addLog(projectId, entry)
        getMainWindow()?.webContents.send('crawl:log', projectId, entry)
        throw new Error(message)
      }
      config.proxy = proxy
    }
    project = { ...project, config }

    const crawler = new Crawler(project, stateManager)
    activeCrawlers.set(projectId, crawler)
    notifyStateChange()

    // Forward events to renderer (logs are also persisted for the Log tab)
    crawler.on('crawl-event', (event) => {
      const cancelled = crawler.isCancelled()
      getMainWindow()?.webContents.send('crawl:event', projectId, { ...event, cancelled })
      if (event.type === 'stats-update') {
        updateTaskbarProgress()
        callbacks.onProgress?.()
      } else if (event.type === 'crawl-complete') {
        // Publish the WARC outcome before the completion event so the renderer
        // shows the archive path in the completion notice.
        const warc = crawler.getWarcResult()
        if (warc) {
          getMainWindow()?.webContents.send('crawl:event', projectId, {
            type: 'warc-export',
            data: warc,
            timestamp: new Date().toISOString()
          })
        }
        if (!cancelled) notifyComplete(projectId, warc)
        notifyStateChange()
      } else if (event.type === 'crawl-error') {
        if (!cancelled) notifyComplete(projectId)
        notifyStateChange()
      } else if (event.type === 'crawl-paused' || event.type === 'crawl-resumed') {
        notifyStateChange()
      }
    })
    crawler.on('log', (entry) => {
      stateManager.addLog(projectId, entry)
      getMainWindow()?.webContents.send('crawl:log', projectId, entry)
    })

    // Start crawling (async, don't await)
    // (a failure is reported through the 'crawl-error' event)
    const run = crawler.start().catch(() => {}).finally(() => {
      activeCrawlers.delete(projectId)
      activeRuns.delete(projectId)
      notifyStateChange()
    })
    activeRuns.set(projectId, run)

    // Return the resolved outputDir so the renderer can update its state —
    // it may have been auto-generated just above.
    return { success: true, outputDir: project.outputDir, project }
  }

  ipcMain.handle('crawl:start', (_event, projectId: string) => launchCrawl(projectId))

  // Re-queue only the failed URLs, then the caller starts the crawl again.
  ipcMain.handle('crawl:retry-failed', (_event, projectId: string) => {
    const count = stateManager.resetFailedUrls(projectId)
    if (count > 0) {
      stateManager.updateProject(projectId, { status: 'idle' })
    }
    notifyStateChange()
    return { success: true, count }
  })

  ipcMain.handle('crawl:pause', (_event, projectId: string) => {
    const crawler = activeCrawlers.get(projectId)
    if (!crawler) throw new Error('No active crawl for this project')
    crawler.pause()
    notifyStateChange()
    return { success: true }
  })

  ipcMain.handle('crawl:resume', (_event, projectId: string) => {
    const crawler = activeCrawlers.get(projectId)
    if (!crawler) throw new Error('No active crawl for this project')
    crawler.resume()
    notifyStateChange()
    return { success: true }
  })

  ipcMain.handle('crawl:cancel', (_event, projectId: string) => {
    const crawler = activeCrawlers.get(projectId)
    if (!crawler) throw new Error('No active crawl for this project')
    crawler.cancel()
    notifyStateChange()
    return { success: true }
  })

  ipcMain.handle('crawl:set-concurrency', (_event, projectId: string, concurrency: number) => {
    const crawler = activeCrawlers.get(projectId)
    if (crawler) {
      crawler.setConcurrency(concurrency)
    }
    return { success: true }
  })

  ipcMain.handle('crawl:set-request-delay', (_event, projectId: string, delayMs: number) => {
    const crawler = activeCrawlers.get(projectId)
    if (crawler) {
      crawler.setRequestDelay(delayMs)
    }
    return { success: true }
  })

  ipcMain.handle('crawl:set-download-speed-limit', (_event, projectId: string, kbps: number) => {
    const crawler = activeCrawlers.get(projectId)
    if (crawler) {
      crawler.setDownloadSpeedLimit(kbps)
    }
    return { success: true }
  })

  ipcMain.handle('crawl:get-stats', (_event, projectId: string) => {
    const crawler = activeCrawlers.get(projectId)
    if (crawler) return crawler.getStats()
    const project = stateManager.getProject(projectId)
    return project?.stats || null
  })

  ipcMain.handle('crawl:is-running', (_event, projectId: string) => {
    return activeCrawlers.has(projectId)
  })

  // Let a freshly (re)loaded renderer re-attach to still-active crawls.
  ipcMain.handle('crawl:get-active', () => {
    return Array.from(activeCrawlers.entries()).map(([projectId, crawler]) => ({
      projectId,
      stats: crawler.getStats(),
      paused: crawler.isPaused(),
      outputDir: crawler.getOutputDir()
    }))
  })

  // Persisted logs for the Log tab (renderer seeds its in-memory buffer)
  ipcMain.handle('log:get', (_event, projectId: string) => {
    return stateManager.getLogs(projectId, stateManager.getAppSettings().maxLogEntries || 10_000)
  })

  ipcMain.handle('log:clear', (_event, projectId: string) => {
    stateManager.clearProjectLogs(projectId)
    return { success: true }
  })

  // Auth: open login window
  ipcMain.handle('auth:capture-cookies', async (_event, loginUrl: string, siteUrl?: string) => {
    const settings = stateManager.getAppSettings()
    const proxy = settings.proxyEnabled ? proxyFromSettings(settings) : undefined
    if (proxy === null) throw new Error(mainT(settings.language, 'settings.proxyIncomplete'))
    return captureAuthCookies(loginUrl, siteUrl, proxy, {
      title: mainT(settings.language, 'form.loginWindowTitle'),
      done: mainT(settings.language, 'form.loginWindowDone')
    })
  })

  async function stopCrawl(projectId: string): Promise<void> {
    activeCrawlers.get(projectId)?.cancel()
    await activeRuns.get(projectId)?.catch(() => {})
  }

  async function stopRunning(): Promise<void> {
    const running = getActiveStates().filter((state) => !state.paused)
    await Promise.all(running.map((state) => stopCrawl(state.projectId)))
  }

  function getActiveStates(): Array<{ projectId: string; paused: boolean; percent: number }> {
    return Array.from(activeCrawlers.entries()).map(([projectId, crawler]) => {
      const percent = Math.round(crawlFraction(crawler.getStats()) * 100)
      return { projectId, paused: crawler.isPaused(), percent }
    })
  }

  /** Projects that are paused or have pending URLs left from an earlier (also a failed) run. */
  function getPendingProjects(): CrawlProject[] {
    const pending: CrawlProject[] = []
    for (const project of stateManager.getAllProjects()) {
      if (project.status === 'paused') {
        pending.push(project)
      } else if (['idle', 'error'].includes(project.status) && stateManager.getPendingUrls(project.id).length > 0) {
        pending.push(project)
      }
    }
    return pending
  }

  async function startPending(): Promise<number> {
    let started = 0
    for (const project of getPendingProjects()) {
      const crawler = activeCrawlers.get(project.id)
      if (crawler) {
        if (crawler.isPaused()) {
          crawler.resume()
          started++
        }
        continue
      }
      try {
        await launchCrawl(project.id)
        started++
      } catch {
        // Skip projects that cannot start (empty or invalid URL)
      }
    }
    notifyStateChange()
    return started
  }

  function pauseAll(): number {
    let paused = 0
    for (const crawler of activeCrawlers.values()) {
      if (!crawler.isPaused()) {
        crawler.pause()
        paused++
      }
    }
    notifyStateChange()
    return paused
  }

  return {
    launchCrawl,
    getActiveStates,
    stopCrawl,
    stopRunning,
    getPendingCount: () => getPendingProjects().length,
    startPending,
    pauseAll
  }
}
