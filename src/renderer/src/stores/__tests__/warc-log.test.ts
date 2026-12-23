import { describe, expect, it } from 'vitest'
import { warcInfoFromLog } from '../download-store'

describe('warcInfoFromLog', () => {
  it('parses a saved archive line with path, size and response count', () => {
    const info = warcInfoFromLog({
      level: 'info',
      message:
        'WARC archive saved: C:\\Users\\Volkan\\Downloads\\wavedo.midilli.tech\\wavedo.midilli.tech.warc.gz (118 responses, 8.9 MB)',
      url: 'C:\\Users\\Volkan\\Downloads\\wavedo.midilli.tech\\wavedo.midilli.tech.warc.gz',
      timestamp: 1
    })
    expect(info).toMatchObject({
      status: 'saved',
      path: 'C:\\Users\\Volkan\\Downloads\\wavedo.midilli.tech\\wavedo.midilli.tech.warc.gz',
      responses: 118,
      bytes: Math.round(8.9 * 1024 * 1024)
    })
  })

  it('maps incomplete, empty and failed lines and ignores unrelated entries', () => {
    const path = '/downloads/site.warc.gz'
    expect(
      warcInfoFromLog({
        level: 'warn',
        message: `WARC archive incomplete: ${path} (2 responses, 1.0 KB); disk full`,
        url: path,
        timestamp: 1
      })?.status
    ).toBe('failed')
    expect(
      warcInfoFromLog({
        level: 'info',
        message: 'WARC archive not created: no files were captured',
        url: path,
        timestamp: 1
      })?.status
    ).toBe('empty')
    expect(
      warcInfoFromLog({
        level: 'warn',
        message: 'WARC archive could not be opened: EACCES',
        url: path,
        timestamp: 1
      })?.status
    ).toBe('failed')
    expect(
      warcInfoFromLog({ level: 'info', message: 'Crawl completed', timestamp: 1 })
    ).toBeNull()
    expect(
      warcInfoFromLog({ level: 'info', message: 'Crawl completed', url: '/x', timestamp: 1 })
    ).toBeNull()
  })
})
