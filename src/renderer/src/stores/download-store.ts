import { defineStore } from 'pinia'
import { ref, computed } from 'vue'

interface CrawlStats {
  totalUrls: number
  downloadedUrls: number
  failedUrls: number
  skippedUrls: number
  unchangedUrls?: number
  totalBytes: number
  filesDownloaded: number
  /** Files of earlier runs that are still part of the copy, per type. */
  kept?: Record<string, { count: number; bytes: number }>
  startTime?: string
  endTime?: string
  duration?: number
  currentUrl?: string
  downloadSpeed?: number
  byType: Record<string, number | { count: number; bytes: number }>
}

interface LogEntry {
  level: 'info' | 'warn' | 'error' | 'debug'
  message: string
  url?: string
  timestamp: number
}

/** Result of the optional WARC export for the last crawl of a project. */
export interface WarcExportInfo {
  status: 'saved' | 'empty' | 'failed'
  path: string
  responses: number
  bytes: number
  error?: string
}

export function warcInfoFromLog(entry: LogEntry): WarcExportInfo | null {
  const path = entry.url
  if (!path || !entry.message.startsWith('WARC archive ')) return null
  if (entry.message.includes('WARC archive saved')) {
    const sizeMatch = /(\d+(?:\.\d+)?)\s*(B|KB|MB|GB)\)/.exec(entry.message)
    const responses = /(\d+) responses/.exec(entry.message)
    const factor: Record<string, number> = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3 }
    return {
      status: 'saved',
      path,
      responses: responses ? Number(responses[1]) : 0,
      bytes: sizeMatch ? Math.round(parseFloat(sizeMatch[1]) * (factor[sizeMatch[2]] ?? 1)) : 0
    }
  }
  if (entry.message.includes('WARC archive incomplete')) {
    return { status: 'failed', path, responses: 0, bytes: 0, error: entry.message }
  }
  if (entry.message.includes('WARC archive not created')) {
    return { status: 'empty', path, responses: 0, bytes: 0 }
  }
  return { status: 'failed', path, responses: 0, bytes: 0, error: entry.message }
}

interface ActiveFile {
  url: string
  filename: string
  percent: number
}

/** Normalized stats shape for UI components */
interface UiStats {
  downloaded: number
  queued: number
  failed: number
  totalBytes: number
  speed: number
  outputDir: string
  byType: Record<string, { count: number; bytes: number }>
}

const emptyUiStats: UiStats = {
  downloaded: 0, queued: 0, failed: 0, totalBytes: 0, speed: 0, outputDir: '', byType: {}
}

function normalizeByType(
  byType: Record<string, number | { count: number; bytes: number }> | undefined
): Record<string, { count: number; bytes: number }> {
  const result: Record<string, { count: number; bytes: number }> = {}
  if (!byType) return result

  for (const [key, value] of Object.entries(byType)) {
    if (typeof value === 'number') {
      result[key] = { count: Number.isFinite(value) ? value : 0, bytes: 0 }
      continue
    }

    const count = Number(value?.count)
    const bytes = Number(value?.bytes)
    result[key] = {
      count: Number.isFinite(count) ? count : 0,
      bytes: Number.isFinite(bytes) ? bytes : 0
    }
  }

  return result
}

/** Downloaded files together with those kept from earlier runs. */
function withKept(stats: CrawlStats): { files: number; bytes: number; byType: UiStats['byType'] } {
  const byType = normalizeByType(stats.byType)
  let files = stats.filesDownloaded
  let bytes = stats.totalBytes
  for (const [type, kept] of Object.entries(stats.kept ?? {})) {
    const current = byType[type] ?? { count: 0, bytes: 0 }
    byType[type] = { count: current.count + kept.count, bytes: current.bytes + kept.bytes }
    files += kept.count
    bytes += kept.bytes
  }
  return { files, bytes, byType }
}

/** Electron wraps errors thrown by the main process in its own prefix. */
function errorText(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  return message.replace(/^Error invoking remote method '[^']*': (Error: )?/, '')
}

export const useDownloadStore = defineStore('download', () => {
  const statsMap = ref<Record<string, CrawlStats>>({})
  const logsMap = ref<Record<string, LogEntry[]>>({})
  const runningProjects = ref<Set<string>>(new Set())
  const pausedProjects = ref<Set<string>>(new Set())
  const stoppedProjects = ref<Set<string>>(new Set())
  const activeFilesMap = ref<Record<string, ActiveFile[]>>({})
  const outputDirMap = ref<Record<string, string>>({})
  const elapsedMap = ref<Record<string, number>>({})
  const justCompleted = ref<Set<string>>(new Set())
  /** Parallel downloads changed during the current run, per project. */
  const concurrencyMap = ref<Record<string, number>>({})
  /** Latest WARC export outcome per project (path shown in the UI). */
  const warcMap = ref<Record<string, WarcExportInfo>>({})
  /** Text of the app-wide error notice; empty when none. */
  const startError = ref('')
  const _elapsedTimers = new Map<string, ReturnType<typeof setInterval>>()
  const maxLogEntries = 10_000

  function _startElapsedTimer(projectId: string): void {
    if (_elapsedTimers.has(projectId)) return
    const timer = setInterval(() => {
      elapsedMap.value[projectId] = (elapsedMap.value[projectId] ?? 0) + 1
    }, 1000)
    _elapsedTimers.set(projectId, timer)
  }

  function _stopElapsedTimer(projectId: string): void {
    const timer = _elapsedTimers.get(projectId)
    if (timer) {
      clearInterval(timer)
      _elapsedTimers.delete(projectId)
    }
  }

  /** Seconds the run has worked, also when the main process started it. */
  function _elapsedSince(stats: CrawlStats | undefined): number {
    // Without pauses; older events only know the start time
    if (stats?.duration !== undefined) return Math.round(stats.duration / 1000)
    const started = Date.parse(stats?.startTime ?? '')
    return Number.isNaN(started) ? 0 : Math.max(0, Math.round((Date.now() - started) / 1000))
  }

  function getElapsed(projectId: string): number {
    return elapsedMap.value[projectId] ?? 0
  }

  function getStats(projectId: string): UiStats {
    const s = statsMap.value[projectId]
    if (!s) return { ...emptyUiStats }
    const { files, bytes, byType } = withKept(s)
    const isActive = runningProjects.value.has(projectId) || pausedProjects.value.has(projectId)
    return {
      downloaded: files,
      queued: isActive ? Math.max(0, s.totalUrls - s.downloadedUrls - s.failedUrls - s.skippedUrls) : 0,
      failed: s.failedUrls,
      totalBytes: bytes,
      speed: isActive ? (s.downloadSpeed || 0) : 0,
      outputDir: outputDirMap.value[projectId] || '',
      byType
    }
  }

  function hydrateProjectState(projectId: string, payload: { stats?: CrawlStats; outputDir?: string }): void {
    if (payload.stats) {
      statsMap.value[projectId] = payload.stats
    }
    if (payload.outputDir) {
      outputDirMap.value[projectId] = payload.outputDir
    }
  }

  /**
   * Re-attach the UI to crawls that are still running in the main process
   * (e.g. after a renderer reload). Paused crawls restore their paused state
   * so the correct Resume button shows instead of Start.
   */
  async function hydrateActiveCrawls(): Promise<void> {
    try {
      const active = await window.api.getActiveCrawls()
      if (!Array.isArray(active)) return
      for (const item of active) {
        const { projectId } = item
        if (!projectId || runningProjects.value.has(projectId) || pausedProjects.value.has(projectId)) {
          continue
        }
        if (item.stats) statsMap.value[projectId] = item.stats
        if (item.outputDir) outputDirMap.value[projectId] = item.outputDir
        elapsedMap.value[projectId] = _elapsedSince(item.stats)
        if (item.paused) {
          pausedProjects.value.add(projectId)
        } else {
          runningProjects.value.add(projectId)
          _startElapsedTimer(projectId)
        }
        stoppedProjects.value.delete(projectId)
      }
    } catch { /* non-fatal: live events will re-attach anyway */ }
  }

  /**
   * Show the numbers and WARC archive of the last finished run after an app
   * restart. Interrupted runs are left alone: their saved stats are partial
   * and would look like a finished download.
   */
  async function restoreLastRun(
    project: { id: string; status: string; stats?: CrawlStats } | null
  ): Promise<void> {
    if (!project || project.status !== 'completed' || isRunning(project.id) || isPaused(project.id)) return
    if (!statsMap.value[project.id] && project.stats?.totalUrls) {
      statsMap.value[project.id] = project.stats
      elapsedMap.value[project.id] = Math.round((project.stats.duration ?? 0) / 1000)
    }
    await loadPersistedLogs(project.id)
  }

  /** Seed the in-memory log buffer from SQLite on first open of the Log tab. */
  async function loadPersistedLogs(projectId: string): Promise<void> {
    if (logsMap.value[projectId]?.length) return
    try {
      const rows = await window.api.getProjectLogs(projectId)
      if (Array.isArray(rows) && rows.length > 0 && !logsMap.value[projectId]?.length) {
        logsMap.value[projectId] = rows as LogEntry[]
        seedWarcFromLogs(projectId, rows as LogEntry[])
      }
    } catch { /* non-fatal */ }
  }

  const getRunningCount = computed(() => runningProjects.value.size)

  function getLogs(projectId: string): LogEntry[] {
    return logsMap.value[projectId] ?? []
  }

  function getActiveFiles(projectId: string): ActiveFile[] {
    return activeFilesMap.value[projectId] ?? []
  }

  function handleCrawlEvent(projectId: string, event: { type: string; data: any; cancelled?: boolean }): void {
    switch (event.type) {
      case 'warc-export':
        warcMap.value[projectId] = event.data as WarcExportInfo
        break
      case 'stats-update':
        statsMap.value[projectId] = event.data as CrawlStats
        // Do not override a user pause or stop with in-flight stats updates.
        if (event.cancelled || pausedProjects.value.has(projectId)) break
        if (!runningProjects.value.has(projectId)) {
          // Started by the main process, for example from the tray menu.
          elapsedMap.value[projectId] = _elapsedSince(event.data)
          _startElapsedTimer(projectId)
          runningProjects.value.add(projectId)
          justCompleted.value.delete(projectId)
          _refreshProjectRow(projectId)
        }
        stoppedProjects.value.delete(projectId)
        break
      case 'active-downloads':
        activeFilesMap.value[projectId] = event.data as ActiveFile[]
        break
      case 'crawl-complete':
      case 'crawl-error':
        statsMap.value[projectId] = event.data as CrawlStats
        _stopElapsedTimer(projectId)
        runningProjects.value.delete(projectId)
        pausedProjects.value.delete(projectId)
        if (event.cancelled) {
          stoppedProjects.value.add(projectId)
        } else if (event.type === 'crawl-complete' && !(event.data.failedUrls > 0 && !event.data.downloadedUrls && !event.data.unchangedUrls)) {
          justCompleted.value.add(projectId)
        }
        _refreshProjectRow(projectId)
        break
      case 'crawl-paused':
        _stopElapsedTimer(projectId)
        runningProjects.value.delete(projectId)
        pausedProjects.value.add(projectId)
        _refreshProjectRow(projectId)
        break
      case 'crawl-resumed':
        _startElapsedTimer(projectId)
        runningProjects.value.add(projectId)
        pausedProjects.value.delete(projectId)
        stoppedProjects.value.delete(projectId)
        _refreshProjectRow(projectId)
        break
    }
  }

  /** The sidebar and home page show the saved status, also for other projects. */
  async function _refreshProjectRow(projectId: string): Promise<void> {
    try {
      const { useProjectStore } = await import('./project-store')
      await useProjectStore().refreshProject(projectId)
    } catch { /* non-fatal */ }
  }

  function addLog(projectId: string, entry: LogEntry): void {
    if (!logsMap.value[projectId]) {
      logsMap.value[projectId] = []
    }
    const logs = logsMap.value[projectId]
    logs.push(entry)
    if (logs.length > maxLogEntries) {
      logs.splice(0, logs.length - maxLogEntries)
    }
  }

  /**
   * Rebuild the WARC location from persisted logs after an app restart. The
   * crawler logs the archive path as the `url` of its WARC lifecycle lines.
   */
  function seedWarcFromLogs(projectId: string, rows: LogEntry[]): void {
    if (warcMap.value[projectId]) return
    for (let i = rows.length - 1; i >= 0; i--) {
      const entry = rows[i]
      // Older runs may have exported an archive that this run did not.
      if (entry.message.startsWith('Starting crawl: ')) return
      if (!entry.url || !entry.message.startsWith('WARC archive ')) continue
      const info = warcInfoFromLog(entry)
      if (info) {
        warcMap.value[projectId] = info
        return
      }
    }
  }

  function getWarcInfo(projectId: string): WarcExportInfo | null {
    return warcMap.value[projectId] ?? null
  }

  function clearLogs(projectId: string): void {
    logsMap.value[projectId] = []
  }

  function isRunning(projectId: string): boolean {
    return runningProjects.value.has(projectId)
  }

  function isPaused(projectId: string): boolean {
    return pausedProjects.value.has(projectId)
  }

  function isStopped(projectId: string): boolean {
    return stoppedProjects.value.has(projectId)
  }

  /** True (once) if the last finished run ended with 'crawl-complete'. */
  function consumeCompleted(projectId: string): boolean {
    if (!justCompleted.value.has(projectId)) return false
    justCompleted.value.delete(projectId)
    return true
  }

  async function startCrawl(projectId: string): Promise<void> {
    // Clear previous run state so a manual restart begins from 0% in UI.
    const previousStats = statsMap.value[projectId]
    justCompleted.value.delete(projectId)
    statsMap.value[projectId] = {
      totalUrls: 0,
      downloadedUrls: 0,
      failedUrls: 0,
      skippedUrls: 0,
      totalBytes: 0,
      filesDownloaded: 0,
      byType: {}
    }
    activeFilesMap.value[projectId] = []
    delete warcMap.value[projectId]
    delete concurrencyMap.value[projectId]

    let result: Awaited<ReturnType<typeof window.api.startCrawl>>
    try {
      result = await window.api.startCrawl(projectId)
    } catch (err) {
      // Nothing was started: keep showing the last run
      if (previousStats) statsMap.value[projectId] = previousStats
      else delete statsMap.value[projectId]
      throw new Error(errorText(err), { cause: err })
    }
    if (result?.success) {
      elapsedMap.value[projectId] = 0
      _stopElapsedTimer(projectId)
      _startElapsedTimer(projectId)
      runningProjects.value.add(projectId)
      pausedProjects.value.delete(projectId)
      stoppedProjects.value.delete(projectId)

      // Main may have auto-generated the output dir — keep UI in sync so
      // "Open Folder" never receives an empty path.
      if (result.outputDir) {
        outputDirMap.value[projectId] = result.outputDir
      }
      if (result.project) {
        try {
          const { useProjectStore } = await import('./project-store')
          const projectStore = useProjectStore()
          const row = projectStore.projects.find((p) => p.id === projectId)
          if (row) {
            row.outputDir = result.project.outputDir ?? row.outputDir
            row.status = result.project.status ?? row.status
          }
        } catch { /* non-fatal */ }
      }
    }
  }

  /** Show an error in the app-wide notice, for places without their own. */
  function reportError(err: unknown): void {
    startError.value = errorText(err)
  }

  /**
   * Start a project that was just created. The caller navigates away, so a
   * failure is kept here for the app-wide notice instead of being thrown.
   */
  async function startNewProject(projectId: string): Promise<void> {
    try {
      await startCrawl(projectId)
    } catch (err) {
      reportError(err)
    }
  }

  async function pauseCrawl(projectId: string): Promise<void> {
    await window.api.pauseCrawl(projectId)
  }

  async function resumeCrawl(projectId: string): Promise<void> {
    await window.api.resumeCrawl(projectId)
  }

  async function cancelCrawl(projectId: string): Promise<void> {
    await window.api.cancelCrawl(projectId)
    _stopElapsedTimer(projectId)
    runningProjects.value.delete(projectId)
    pausedProjects.value.delete(projectId)
    stoppedProjects.value.add(projectId)
  }

  /** Re-queue only failed URLs; caller starts the crawl to process them. */
  async function retryFailed(projectId: string): Promise<number> {
    const result = await window.api.retryFailedUrls(projectId)
    return result?.count ?? 0
  }

  /** Called when a cron-scheduled trigger fires for a project. */
  async function handleScheduledTrigger(projectId: string): Promise<void> {
    try {
      if (isRunning(projectId) || isPaused(projectId)) return // already active
      await startCrawl(projectId)
    } catch { /* scheduled run failed; main process logs details */ }
  }

  async function setConcurrency(projectId: string, n: number): Promise<void> {
    concurrencyMap.value[projectId] = n
    await window.api.setConcurrency(projectId, n)
  }

  async function setRequestDelay(projectId: string, delayMs: number): Promise<void> {
    await window.api.setRequestDelay(projectId, delayMs)
  }

  async function setDownloadSpeedLimit(projectId: string, kbps: number): Promise<void> {
    const setLimit = (window.api as any).setDownloadSpeedLimit
    if (typeof setLimit !== 'function') {
      throw new Error('Download speed throttle is unavailable in this app session. Please restart WebScoop.')
    }
    await setLimit(projectId, kbps)
  }

  /** Drop everything kept for a deleted project. */
  function forgetProject(projectId: string): void {
    _stopElapsedTimer(projectId)
    for (const map of [
      statsMap, logsMap, activeFilesMap, outputDirMap, elapsedMap, warcMap, concurrencyMap
    ]) {
      delete map.value[projectId]
    }
    for (const set of [runningProjects, pausedProjects, stoppedProjects, justCompleted]) {
      set.value.delete(projectId)
    }
  }

  function setOutputDir(projectId: string, dir: string): void {
    outputDirMap.value[projectId] = dir
  }

  return {
    statsMap,
    logsMap,
    runningProjects,
    pausedProjects,
    stoppedProjects,
    activeFilesMap,
    elapsedMap,
    concurrencyMap,
    forgetProject,
    getStats,
    hydrateProjectState,
    hydrateActiveCrawls,
    loadPersistedLogs,
    restoreLastRun,
    startError,
    reportError,
    startNewProject,
    getElapsed,
    getRunningCount,
    getLogs,
    getActiveFiles,
    handleCrawlEvent,
    addLog,
    clearLogs,
    isRunning,
    isPaused,
    isStopped,
    consumeCompleted,
    startCrawl,
    pauseCrawl,
    resumeCrawl,
    cancelCrawl,
    retryFailed,
    handleScheduledTrigger,
    setConcurrency,
    setRequestDelay,
    setDownloadSpeedLimit,
    setOutputDir,
    getWarcInfo
  }
})
