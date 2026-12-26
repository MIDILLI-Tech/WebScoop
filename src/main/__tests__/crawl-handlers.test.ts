import { beforeEach, expect, it, vi } from 'vitest'
import { StateManager } from '../../core/state-manager'
import { defaultCrawlConfig, defaultStats, type CrawlProject } from '../../core/types'
import { registerCrawlHandlers } from '../ipc/crawl-handlers'

vi.mock('electron', () => ({ ipcMain: { handle: () => {} }, app: {}, Notification: class {} }))
vi.mock('../../core/auth-manager', () => ({ captureAuthCookies: vi.fn() }))

let state: StateManager
beforeEach(() => {
  state = new StateManager(':memory:', 'de')
})

function addProject(id: string, status: CrawlProject['status']): void {
  const url = `http://127.0.0.1:9/${id}`
  state.createProject({
    id, name: id, url, outputDir: `C:/none/${id}`, status, config: defaultCrawlConfig(),
    stats: defaultStats(), createdAt: '', updatedAt: ''
  })
  state.addUrl(id, url, null, 0)
}

it('offers failed downloads with pending addresses as pending', () => {
  addProject('failed', 'error')
  addProject('done', 'completed')
  expect(registerCrawlHandlers(state, () => null).getPendingCount()).toBe(1)
})

it('does not start without a proxy that is enabled but incomplete', async () => {
  addProject('p', 'idle')
  state.updateAppSettings({ ...state.getAppSettings(), proxyEnabled: true, proxyHost: '' })
  const api = registerCrawlHandlers(state, () => null)
  await expect(api.launchCrawl('p')).rejects.toThrow('Proxy ist aktiviert')
  expect(api.getActiveStates()).toEqual([])
  expect(state.getLogs('p', 10)).toHaveLength(1)
})

it('uses the system language until settings are saved', () => {
  expect(state.getAppSettings().language).toBe('de')
  state.updateAppSettings({ ...state.getAppSettings(), language: 'fr' })
  expect(state.getAppSettings().language).toBe('fr')
})
