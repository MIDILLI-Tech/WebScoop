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
  deleteProject: vi.fn(),
  getProject: vi.fn(),
  setConcurrency: vi.fn(),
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

  it('includes the files kept from earlier runs', async () => {
    api.getProjectLogs.mockResolvedValue([])
    const store = useDownloadStore()
    const kept = { html: { count: 3, bytes: 50 }, css: { count: 1, bytes: 5 } }
    await store.restoreLastRun({ id: 'p', status: 'completed', stats: { ...stats, kept } })
    expect(store.getStats('p')).toMatchObject({
      downloaded: 16,
      totalBytes: 1155,
      byType: { html: { count: 15, bytes: 1150 }, css: { count: 1, bytes: 5 } }
    })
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

describe('crawls started by the main process', () => {
  it('count the time since the run began', () => {
    vi.useFakeTimers()
    const store = useDownloadStore()
    const running = { ...stats, duration: undefined, startTime: new Date(Date.now() - 60_000).toISOString() }
    store.handleCrawlEvent('p', { type: 'stats-update', data: running })
    vi.advanceTimersByTime(5000)
    expect(store.getElapsed('p')).toBe(65)
    store.handleCrawlEvent('p', { type: 'crawl-complete', data: running })
    vi.useRealTimers()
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

describe('live crawl state', () => {
  it('keeps the live parallel downloads per project until the next start', async () => {
    api.startCrawl.mockResolvedValue({ success: true })
    const store = useDownloadStore()
    await store.setConcurrency('a', 9)
    expect(store.concurrencyMap).toEqual({ a: 9 })
    await store.startCrawl('a')
    expect(store.concurrencyMap).toEqual({})
    store.forgetProject('a')
  })

  it('reports a cancelled crawl as stopped, not as completed', () => {
    const store = useDownloadStore()
    store.handleCrawlEvent('a', { type: 'stats-update', data: stats })
    store.handleCrawlEvent('a', { type: 'crawl-complete', data: stats, cancelled: true })
    expect([store.isRunning('a'), store.isStopped('a'), store.consumeCompleted('a')]).toEqual([false, true, false])
    store.handleCrawlEvent('b', { type: 'crawl-complete', data: stats, cancelled: false })
    expect([store.isStopped('b'), store.consumeCompleted('b')]).toEqual([false, true])
  })

  it('updates the project list when a crawl ends', async () => {
    api.getProject.mockResolvedValue({ id: 'a', status: 'idle' })
    const projects = useProjectStore()
    projects.projects = [{ id: 'a', status: 'crawling' }] as never
    useDownloadStore().handleCrawlEvent('a', { type: 'crawl-complete', data: stats, cancelled: true })
    await vi.waitFor(() => expect(projects.projects[0].status).toBe('idle'))
  })

  it('forgets a deleted project', async () => {
    const store = useDownloadStore()
    store.handleCrawlEvent('a', { type: 'crawl-resumed', data: null })
    store.handleCrawlEvent('a', { type: 'stats-update', data: stats })
    store.addLog('a', log('x'))
    await useProjectStore().deleteProject('a')
    expect(store.isRunning('a')).toBe(false)
    expect(store.getLogs('a')).toEqual([])
    expect(store.getStats('a').downloaded).toBe(0)
  })
})

describe('runs that follow another one', () => {
  const event = (type: string, extra = {}) => ({ type, data: stats, ...extra })

  it('refresh the project row when the tray starts them, and leave out pauses', async () => {
    api.getProject.mockResolvedValue({ id: 'p', status: 'crawling' })
    useProjectStore().projects = [{ id: 'p', status: 'idle' }] as never
    const store = useDownloadStore()
    store.handleCrawlEvent('p', event('stats-update', {
      data: { ...stats, duration: 5000, startTime: new Date(Date.now() - 60_000).toISOString() }
    }))
    await vi.waitFor(() => expect(useProjectStore().projects[0].status).toBe('crawling'))
    expect(store.getElapsed('p')).toBe(5)
    store.forgetProject('p')
  })

  it('do not report the earlier completion after a cancel', async () => {
    api.startCrawl.mockResolvedValue({ success: true })
    const store = useDownloadStore()
    store.handleCrawlEvent('p', event('crawl-complete'))
    await store.startCrawl('p')
    store.handleCrawlEvent('p', event('crawl-complete', { cancelled: true }))
    expect(store.consumeCompleted('p')).toBe(false)
  })

  it('keep the numbers of the last run when they cannot start', async () => {
    api.startCrawl.mockRejectedValue(new Error('no proxy'))
    const store = useDownloadStore()
    store.handleCrawlEvent('p', event('crawl-complete'))
    await expect(store.startCrawl('p')).rejects.toThrow('no proxy')
    expect(store.getStats('p').downloaded).toBe(12)
  })
})
