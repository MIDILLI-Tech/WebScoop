import type { MenuItemConstructorOptions } from 'electron'
import type { CrawlStats } from '../core/types'

export interface TrayProjectItem {
  id: string
  name: string
  paused: boolean
  percent: number
}

export interface TrayState {
  lang: string
  projects: TrayProjectItem[]
  runningCount: number
  pausedCount: number
  pendingCount: number
}

export interface TrayActions {
  show: () => void
  quit: () => void
  startPending: () => void
  pauseAll: () => void
}

export type TrayTranslate = (key: string, params?: Record<string, string>) => string

/** Tooltip shown when the cursor rests on the tray icon. */
export function getTrayTooltip(state: TrayState, t: TrayTranslate): string {
  const { projects, runningCount, pausedCount } = state

  if (projects.length === 1) {
    const project = projects[0]
    return t('tray.tooltipSingle', {
      project: project.name,
      status: t(project.paused ? 'tray.paused' : 'tray.running'),
      percent: String(project.percent)
    })
  }

  if (projects.length > 1) {
    if (runningCount > 0 && pausedCount > 0) {
      return t('tray.tooltipMixed', {
        running: String(runningCount),
        paused: String(pausedCount)
      })
    }
    if (runningCount > 0) {
      return t('tray.tooltipRunning', { count: String(runningCount) })
    }
    if (pausedCount > 0) {
      return t('tray.tooltipPaused', { count: String(pausedCount) })
    }
  }

  return 'WebScoop'
}

/** A single & in a menu label is read as a keyboard shortcut and disappears. */
const menuText = (text: string): string => text.replace(/&/g, '&&')

/**
 * Progress on the taskbar icon for all active downloads together; null when
 * there is none. Paused ones count only while no other is running.
 */
export function taskbarProgress(
  states: Array<{ paused: boolean; percent: number }>
): { value: number; paused: boolean } | null {
  const running = states.filter((state) => !state.paused)
  const shown = running.length > 0 ? running : states
  if (shown.length === 0) return null
  const sum = shown.reduce((total, state) => total + state.percent, 0)
  return { value: sum / shown.length / 100, paused: running.length === 0 }
}

/** Progress as in the project view: failed and skipped files are finished too. */
export function crawlFraction(stats: CrawlStats | undefined): number {
  if (!stats) return 0
  const kept = Object.values(stats.kept ?? {}).reduce((sum, { count }) => sum + count, 0)
  const done = stats.filesDownloaded + kept
  const remaining = Math.max(
    0,
    stats.totalUrls - stats.downloadedUrls - stats.failedUrls - stats.skippedUrls
  )
  return done + remaining > 0 ? done / (done + remaining) : 0
}

/**
 * Tray menu: greyed-out summary + per-project status rows, then
 * "Start pending" and "Pause all" actions that turn on only when useful.
 */
export function buildTrayMenuTemplate(
  state: TrayState,
  t: TrayTranslate,
  actions: TrayActions
): MenuItemConstructorOptions[] {
  const { projects, runningCount, pausedCount, pendingCount } = state
  const template: MenuItemConstructorOptions[] = [
    { label: t('tray.show'), click: actions.show }
  ]

  if (projects.length > 0) {
    template.push({ type: 'separator' })
    let summaryKey = 'tray.summaryPaused'
    if (runningCount > 0 && pausedCount > 0) summaryKey = 'tray.summaryMixed'
    else if (runningCount > 0) summaryKey = 'tray.summaryRunning'
    template.push({
      label: t(summaryKey, {
        count: String(runningCount || pausedCount),
        running: String(runningCount),
        paused: String(pausedCount)
      }),
      enabled: false
    })
    for (const project of projects) {
      template.push({
        label: t('tray.itemStatus', {
          project: menuText(project.name),
          status: t(project.paused ? 'tray.paused' : 'tray.running')
        }),
        enabled: false
      })
    }
  }

  template.push({ type: 'separator' })
  template.push({
    label: t('tray.startPending', { count: String(pendingCount) }),
    enabled: pendingCount > 0,
    click: actions.startPending
  })
  template.push({
    label: t('tray.pauseAll', { count: String(runningCount) }),
    enabled: runningCount > 0,
    click: actions.pauseAll
  })
  template.push({ type: 'separator' })
  template.push({ label: t('tray.quit'), click: actions.quit })

  return template
}
