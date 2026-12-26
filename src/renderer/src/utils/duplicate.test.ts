import { describe, expect, it } from 'vitest'
import { duplicateProjectData, nextCopyName } from './duplicate'

describe('nextCopyName', () => {
  it('counts up instead of reusing a name', () => {
    expect(nextCopyName('Site', ['Site'])).toBe('Site (copy)')
    expect(nextCopyName('Site', ['Site', 'site (COPY)'])).toBe('Site (copy 2)')
    expect(nextCopyName('Site (copy)', ['Site', 'Site (copy)'])).toBe('Site (copy 2)')
    expect(nextCopyName('Site (copy 2)', ['Site (copy)', 'Site (copy 2)'])).toBe('Site (copy 3)')
  })
})

describe('duplicateProjectData', () => {
  const site = {
    name: 'Site',
    url: 'https://a.test/',
    outputDir: 'C:\\d\\site',
    config: { filters: { includeExtensions: ['.png'] } },
    schedule: { enabled: true, cron: '0 2 * * *' }
  }

  it('gives a copy of a copy its own folder', () => {
    const first = duplicateProjectData(site, [site])
    const second = duplicateProjectData(first, [site, first])
    expect(new Set([site.outputDir, first.outputDir, second.outputDir]).size).toBe(3)
    expect(second.name).toBe('Site (copy 2)')
    expect(second.schedule).toEqual(site.schedule)
  })

  it('does not share settings with the original and keeps an empty folder empty', () => {
    const copy = duplicateProjectData({ ...site, outputDir: '', schedule: undefined }, [site])
    expect(copy.outputDir).toBe('')
    expect(copy.schedule).toBeUndefined()
    expect(copy.config).toEqual(site.config)
    expect(copy.config).not.toBe(site.config)
  })
})
