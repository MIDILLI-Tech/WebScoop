import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Crawler } from '../crawler'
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
