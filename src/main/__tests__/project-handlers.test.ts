import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Scheduler } from '../../core/scheduler'
import type { StateManager } from '../../core/state-manager'
import { defaultAppSettings } from '../../core/types'
import { registerProjectHandlers } from '../ipc/project-handlers'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({
  ipcMain: { handle: (name: string, fn: (...args: unknown[]) => unknown) => handlers.set(name, fn) }
}))

const steps: string[] = []
const scheduler = { scheduleProject: vi.fn(), unscheduleProject: vi.fn() }
const state = {
  getAppSettings: () => defaultAppSettings(),
  getAllProjects: () => [{ id: 'other', outputDir: 'C:/dl/site' }],
  createProject: (project: unknown) => project,
  deleteProject: () => steps.push('deleted')
}

beforeEach(() => {
  steps.length = 0
  vi.clearAllMocks()
  registerProjectHandlers(
    state as unknown as StateManager,
    scheduler as unknown as Scheduler,
    undefined,
    undefined,
    {
      stopCrawl: async () => {
        await new Promise((resolve) => setTimeout(resolve, 5))
        steps.push('stopped')
      }
    }
  )
})

describe('project handlers', () => {
  it('waits for a running crawl to stop before deleting its project', async () => {
    await handlers.get('project:delete')!(null, 'p')
    expect(steps).toEqual(['stopped', 'deleted'])
  })

  it('gives a second project with the same name its own folder', () => {
    const project = handlers.get('project:create')!(null, { url: 'https://a.test/', outputDir: 'C:/dl/site' })
    expect(project).toMatchObject({ outputDir: 'C:/dl/site_2' })
  })

  it('activates the schedule of a duplicated project at once', () => {
    const schedule = { enabled: true, cron: '0 2 * * *', incrementalOnly: false }
    handlers.get('project:create')!(null, { name: 'Copy', url: 'https://a.test/', schedule })
    expect(scheduler.scheduleProject).toHaveBeenCalledWith(expect.objectContaining({ name: 'Copy', schedule }))
    handlers.get('project:create')!(null, { name: 'Plain', url: 'https://a.test/' })
    expect(scheduler.scheduleProject).toHaveBeenCalledTimes(1)
  })
})
