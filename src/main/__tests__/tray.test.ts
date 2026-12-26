import { describe, it, expect, vi } from 'vitest'
import { buildTrayMenuTemplate, getTrayTooltip, type TrayState, crawlFraction, taskbarProgress } from '../tray'
import { mainT } from '../i18n'

const t = (key: string, params: Record<string, string> = {}): string => mainT('en', key, params)

function actions() {
  return {
    show: vi.fn(),
    quit: vi.fn(),
    startPending: vi.fn(),
    pauseAll: vi.fn()
  }
}

function labels(template: ReturnType<typeof buildTrayMenuTemplate>): string[] {
  return template
    .filter((item) => item.type !== 'separator')
    .map((item) => String(item.label))
}

describe('tray tooltip', () => {
  it('uses the plain app name when nothing is active', () => {
    const state: TrayState = { lang: 'en', projects: [], runningCount: 0, pausedCount: 0, pendingCount: 0 }
    expect(getTrayTooltip(state, t)).toBe('WebScoop')
  })

  it('shows project name, state and percent for a single active project', () => {
    const state: TrayState = {
      lang: 'en',
      projects: [{ id: '1', name: 'midilli.tech', paused: false, percent: 42 }],
      runningCount: 1,
      pausedCount: 0,
      pendingCount: 0
    }
    expect(getTrayTooltip(state, t)).toBe('WebScoop — midilli.tech: Running (42%)')
  })

  it('reports counts when several projects are active', () => {
    const running: TrayState = {
      lang: 'en',
      projects: [
        { id: '1', name: 'a', paused: false, percent: 10 },
        { id: '2', name: 'b', paused: false, percent: 20 }
      ],
      runningCount: 2,
      pausedCount: 0,
      pendingCount: 0
    }
    expect(getTrayTooltip(running, t)).toBe('WebScoop — 2 projects running')

    const mixed: TrayState = {
      lang: 'en',
      projects: [
        { id: '1', name: 'a', paused: false, percent: 10 },
        { id: '2', name: 'b', paused: true, percent: 20 }
      ],
      runningCount: 1,
      pausedCount: 1,
      pendingCount: 1
    }
    expect(getTrayTooltip(mixed, t)).toBe('WebScoop — 1 running, 1 paused')
  })
})

describe('tray menu', () => {
  it('shows greyed actions when idle', () => {
    const state: TrayState = { lang: 'en', projects: [], runningCount: 0, pausedCount: 0, pendingCount: 0 }
    const template = buildTrayMenuTemplate(state, t, actions())
    expect(labels(template)).toEqual([
      'Show WebScoop',
      'Start pending (0)',
      'Pause all (0)',
      'Quit'
    ])
    const startItem = template.find((item) => String(item.label).startsWith('Start pending'))
    const pauseItem = template.find((item) => String(item.label).startsWith('Pause all'))
    expect(startItem?.enabled).toBe(false)
    expect(pauseItem?.enabled).toBe(false)
  })

  it('marks status rows disabled and enables the matching action', () => {
    const act = actions()
    const state: TrayState = {
      lang: 'en',
      projects: [
        { id: '1', name: 'midilli.tech', paused: false, percent: 42 },
        { id: '2', name: 'other.com', paused: true, percent: 70 }
      ],
      runningCount: 1,
      pausedCount: 1,
      pendingCount: 1
    }
    const template = buildTrayMenuTemplate(state, t, act)
    expect(labels(template)).toEqual([
      'Show WebScoop',
      '1 running, 1 paused',
      'midilli.tech — Running',
      'other.com — Paused',
      'Start pending (1)',
      'Pause all (1)',
      'Quit'
    ])
    const statusRows = template.filter((item) => String(item.label).includes(' — '))
    expect(statusRows).toHaveLength(2)
    expect(statusRows.every((item) => item.enabled === false)).toBe(true)
    const summary = template.find((item) => item.label === '1 running, 1 paused')
    expect(summary?.enabled).toBe(false)

    const startItem = template.find((item) => String(item.label).startsWith('Start pending'))
    const pauseItem = template.find((item) => String(item.label).startsWith('Pause all'))
    expect(startItem?.enabled).toBe(true)
    expect(pauseItem?.enabled).toBe(true)
    startItem?.click?.({} as never, undefined, {} as never)
    pauseItem?.click?.({} as never, undefined, {} as never)
    expect(act.startPending).toHaveBeenCalledOnce()
    expect(act.pauseAll).toHaveBeenCalledOnce()
  })
})

describe('crawlFraction', () => {
  it('reaches 1 when the rest failed or was skipped', () => {
    const stats = {
      totalUrls: 10, downloadedUrls: 6, filesDownloaded: 6, failedUrls: 1, skippedUrls: 3, totalBytes: 1, byType: {}
    }
    expect(crawlFraction(stats)).toBe(1)
    expect(crawlFraction({ ...stats, skippedUrls: 1 })).toBeCloseTo(0.75)
    expect(crawlFraction(undefined)).toBe(0)
  })
})

describe('taskbar progress', () => {
  it('covers all running downloads and shows paused ones only on their own', () => {
    const paused = { paused: true, percent: 90 }
    expect(taskbarProgress([])).toBeNull()
    expect(taskbarProgress([{ paused: false, percent: 20 }, { paused: false, percent: 60 }, paused])).toEqual({
      value: 0.4,
      paused: false
    })
    expect(taskbarProgress([paused])).toEqual({ value: 0.9, paused: true })
  })
})

it('keeps an & in project names of the menu', () => {
  const state: TrayState = {
    lang: 'en',
    projects: [{ id: '1', name: 'Tom & Jerry', paused: false, percent: 1 }],
    runningCount: 1,
    pausedCount: 0,
    pendingCount: 0
  }
  expect(labels(buildTrayMenuTemplate(state, t, actions())).join()).toContain('Tom && Jerry')
})
