import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useBrowserServer } from '../../composables/useBrowserServer'
import { useDownloadStore } from '../download-store'
import { useProjectStore } from '../project-store'

const stats = {
  totalUrls: 12,
  downloadedUrls: 12,
  failedUrls: 0,
  skippedUrls: 0,
  totalBytes: 1100,
  filesDownloaded: 12,
  duration: 11_000,
  byType: { html: { count: 12, bytes: 1100 } }
}
const log = (message: string, url?: string) => ({ level: 'info' as const, message, url, timestamp: 1 })
const saved = log('WARC archive saved: /d/site.warc.gz (12 responses, 1.0 KB)', '/d/site.warc.gz')

const api = {
  startCrawl: vi.fn(),
  getProjectLogs: vi.fn(),
  updateProject: vi.fn(),
  isBrowserServerRunning: vi.fn(),
  openProjectInBrowser: vi.fn()
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.resetAllMocks()
  vi.stubGlobal('window', { api })
})

describe('restoreLastRun', () => {
  it('restores numbers, duration and the WARC archive of a completed run', async () => {
    api.getProjectLogs.mockResolvedValue([log('Starting crawl: https://a.test/'), saved])
    const store = useDownloadStore()
    await store.restoreLastRun({ id: 'p', status: 'completed', stats })
    expect(store.getStats('p')).toMatchObject({ downloaded: 12, queued: 0, totalBytes: 1100 })
    expect(store.getElapsed('p')).toBe(11)
    expect(store.getWarcInfo('p')).toMatchObject({ status: 'saved', path: '/d/site.warc.gz' })
  })

  it('does not present an interrupted run as finished', async () => {
    const store = useDownloadStore()
    await store.restoreLastRun({ id: 'p', status: 'idle', stats })
    expect(store.getStats('p').downloaded).toBe(0)
    expect(api.getProjectLogs).not.toHaveBeenCalled()
  })

  it('ignores the archive of an older run', async () => {
    api.getProjectLogs.mockResolvedValue([saved, log('Starting crawl: https://a.test/')])
    const store = useDownloadStore()
    await store.restoreLastRun({ id: 'p', status: 'completed', stats })
    expect(store.getWarcInfo('p')).toBeNull()
  })
})

describe('startNewProject', () => {
  it('keeps the reason when the download cannot start', async () => {
    api.startCrawl.mockRejectedValue(new Error("Error invoking remote method 'crawl:start': Error: disk full"))
    const store = useDownloadStore()
    await store.startNewProject('p')
    expect(store.startError).toBe('disk full')
    expect(store.isRunning('p')).toBe(false)
  })
})

describe('browser server state', () => {
  it('follows the server when a project update closes it', async () => {
    const server = useBrowserServer()
    await server.open('p')
    expect(server.isRunning('p')).toBe(true)
    api.updateProject.mockResolvedValue({ id: 'p' })
    api.isBrowserServerRunning.mockResolvedValue(false)
    await useProjectStore().updateProject('p', { outputDir: '/other' })
    expect(server.isRunning('p')).toBe(false)
  })
})
