import { ipcMain } from 'electron'
import { v4 as uuidv4 } from 'uuid'
import type { StateManager } from '../../core/state-manager'
import type { Scheduler } from '../../core/scheduler'
import type { CrawlProject, AppSettings } from '../../core/types'
import { freeOutputDir } from '../../core/output-dir'
import { defaultCrawlConfig, defaultStats, defaultAppSettings } from '../../core/types'

export interface ProjectHandlerCallbacks {
  /** Stop a running crawl before its project is deleted. */
  stopCrawl?: (projectId: string) => Promise<void>
  /** Close the loopback mirror server of a deleted project. */
  onProjectDeleted?: (projectId: string) => void
  /** Close the mirror server when a project's mirror folder changes. */
  onProjectFolderChanged?: (projectId: string) => void
}

export function registerProjectHandlers(
  stateManager: StateManager,
  scheduler: Scheduler,
  onSettingsChanged?: (settings: AppSettings) => void,
  onProjectsChanged?: () => void,
  callbacks?: ProjectHandlerCallbacks
): void {
  // Keep the live Scheduler in sync whenever a project's schedule changes.
  function syncScheduler(project: CrawlProject): void {
    if (project.schedule?.enabled && project.schedule.cron) {
      scheduler.scheduleProject(project)
    } else {
      scheduler.unscheduleProject(project.id)
    }
  }

  ipcMain.handle('project:get-all', () => {
    return stateManager.getAllProjects()
  })

  ipcMain.handle('project:get', (_event, id: string) => {
    return stateManager.getProject(id)
  })

  ipcMain.handle('project:create', (_event, data: Partial<CrawlProject>) => {
    const now = new Date().toISOString()
    const appSettings = stateManager.getAppSettings()
    const baseConfig = defaultCrawlConfig()
    const settingsConfig = {
      ...baseConfig,
      concurrency: appSettings.defaultConcurrency ?? baseConfig.concurrency,
      requestDelay: appSettings.defaultRequestDelay ?? baseConfig.requestDelay,
      downloadSpeedLimit: appSettings.defaultDownloadSpeedLimit ?? baseConfig.downloadSpeedLimit,
      userAgent: appSettings.defaultUserAgent || baseConfig.userAgent,
      respectRobotsTxt: appSettings.respectRobotsTxt ?? baseConfig.respectRobotsTxt
    }
    const project: CrawlProject = {
      id: uuidv4(),
      name: data.name || 'Untitled Project',
      url: data.url || '',
      outputDir: freeOutputDir(data.outputDir || '', stateManager.getAllProjects()),
      status: 'idle',
      // Partial configs (e.g. quick-grab presets) merge over the
      // settings-aware defaults so the crawler always sees a full CrawlConfig.
      config: { ...settingsConfig, ...(data.config || {}) },
      stats: defaultStats(),
      schedule: data.schedule,
      createdAt: now,
      updatedAt: now
    }
    const created = stateManager.createProject(project)
    // Copies bring their schedule along.
    syncScheduler(project)
    onProjectsChanged?.()
    return created
  })

  ipcMain.handle('project:update', (_event, id: string, updates: Partial<CrawlProject>) => {
    const before = stateManager.getProject(id)
    if (updates.outputDir && updates.outputDir !== before?.outputDir) {
      const others = stateManager.getAllProjects().filter((project) => project.id !== id)
      updates = { ...updates, outputDir: freeOutputDir(updates.outputDir, others) }
    }
    stateManager.updateProject(id, updates)
    const updated = stateManager.getProject(id)
    if (updated && updates.schedule !== undefined) {
      syncScheduler(updated)
    }
    // A changed mirror folder must not keep serving the old folder.
    if (before && updated && (before.outputDir !== updated.outputDir || before.url !== updated.url)) {
      callbacks?.onProjectFolderChanged?.(id)
    }
    onProjectsChanged?.()
    return updated
  })

  ipcMain.handle('project:delete', async (_event, id: string) => {
    scheduler.unscheduleProject(id)
    await callbacks?.stopCrawl?.(id)
    stateManager.deleteProject(id)
    callbacks?.onProjectDeleted?.(id)
    onProjectsChanged?.()
  })

  ipcMain.handle('settings:get', () => {
    return stateManager.getAppSettings()
  })

  ipcMain.handle('settings:update', (_event, incoming: Partial<AppSettings> | undefined) => {
    // Update semantics: start from current stored settings (falling back to
    // defaults), then apply only the known keys provided in the payload.
    // A partial payload can never wipe unrelated fields.
    const base: AppSettings = stateManager.getAppSettings()
    const clean: AppSettings = { ...defaultAppSettings(), ...base }
    if (incoming && typeof incoming === 'object') {
      for (const key of Object.keys(clean) as Array<keyof AppSettings>) {
        if (key in incoming) {
          ;(clean as unknown as Record<string, unknown>)[key] = (
            incoming as unknown as Record<string, unknown>
          )[key]
        }
      }
    }
    stateManager.updateAppSettings(clean)
    onSettingsChanged?.(stateManager.getAppSettings())
    return stateManager.getAppSettings()
  })
}
