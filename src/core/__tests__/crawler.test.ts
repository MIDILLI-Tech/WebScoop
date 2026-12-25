import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Crawler, shouldRenderResource, vitePressFullChunkUrl } from '../crawler'
import { StateManager } from '../state-manager'
import { defaultCrawlConfig, defaultStats, type CrawlProject } from '../types'

function makeCrawler(): { crawler: Crawler; sm: StateManager; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'webscoop-crawler-'))
  const sm = new StateManager(join(dir, 'state.db'))
  const now = new Date().toISOString()
  const project: CrawlProject = {
    id: 'p1',
    name: 'Test',
    url: 'https://example.com',
    outputDir: join(dir, 'out'),
    status: 'idle',
    config: defaultCrawlConfig(),
    stats: defaultStats(),
    createdAt: now,
    updatedAt: now
  }
  return { crawler: new Crawler(project, sm), sm, dir }
}

describe('shouldRenderResource', () => {
  it('renders HTML pages and page-like other URLs, never data or asset files', () => {
    expect(shouldRenderResource('html', 'https://example.com/page.php')).toBe(true)
    expect(shouldRenderResource('other', 'https://example.com/app/settings')).toBe(true)
    expect(shouldRenderResource('other', 'https://example.com/landing.html')).toBe(true)
    expect(shouldRenderResource('other', 'https://example.com/api/data.json')).toBe(false)
    expect(shouldRenderResource('other', 'https://example.com/feed.xml')).toBe(false)
    expect(shouldRenderResource('js', 'https://example.com/app.js')).toBe(false)
    expect(shouldRenderResource('image', 'https://example.com/logo.png')).toBe(false)
  })
})

describe('VitePress page chunks', () => {
  it('derives the chunk used by client-side navigation from the lean one', () => {
    expect(vitePressFullChunkUrl('https://x.dev/assets/guide_deploy.md.DKLr-_5D.lean.js')).toBe(
      'https://x.dev/assets/guide_deploy.md.DKLr-_5D.js'
    )
    expect(vitePressFullChunkUrl('https://x.dev/assets/guide_deploy.md.DKLr0q5D.js')).toBeNull()
    expect(vitePressFullChunkUrl('https://x.dev/assets/app.lean.js')).toBeNull()
  })

  it('queues the full chunk together with the lean one', () => {
    const { crawler, sm, dir } = makeCrawler()
    try {
      const internals = crawler as unknown as {
        enqueueUrl: (url: string, parent: string, depth: number, type?: string) => void
        queue: { has: (url: string) => boolean }
      }
      internals.enqueueUrl('https://example.com/a.md.Ab12.lean.js', 'https://example.com/', 0, 'js')
      expect(internals.queue.has('https://example.com/a.md.Ab12.js')).toBe(true)
    } finally {
      sm.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('render failure fallback', () => {
  it('counts render failures and logs a capped warning', () => {
    const { crawler, sm, dir } = makeCrawler()
    try {
      const logs: Array<{ level: string; message: string }> = []
      crawler.on('log', (entry: { level: string; message: string }) => logs.push(entry))
      const record = (
        crawler as unknown as {
          recordRenderFailure: (url: string, error: string) => void
        }
      ).recordRenderFailure.bind(crawler)

      for (let i = 0; i < 12; i++) {
        record(`https://example.com/${i}`, 'Navigation timeout')
      }

      expect(crawler.getStats().renderFailures).toBe(12)
      const warnings = logs.filter((entry) => entry.level === 'warn')
      expect(warnings).toHaveLength(11)
      expect(warnings[0].message).toContain('Falling back to static download')
      expect(warnings[10].message).toContain('not logged individually')
    } finally {
      sm.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
