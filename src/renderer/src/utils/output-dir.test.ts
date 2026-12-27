import { describe, expect, it } from 'vitest'
import { projectOutputDir } from './output-dir'

describe('projectOutputDir', () => {
  it('joins with the separator of the base directory and cleans the name', () => {
    expect(projectOutputDir('C:\\Downloads', 'My Site: v1')).toBe('C:\\Downloads\\my_site__v1')
    expect(projectOutputDir('/home/me', 'example.com')).toBe('/home/me/example.com')
    expect(projectOutputDir('/home/me', 'Example Inc.')).toBe('/home/me/example_inc_')
  })

  it('writes the Turkish İ as a plain i', () => {
    expect(projectOutputDir('/home/me', 'İstanbul Rehberi')).toBe('/home/me/istanbul_rehberi')
  })

  it('is empty until both parts are known', () => {
    expect(projectOutputDir('', 'a')).toBe('')
    expect(projectOutputDir('/home/me', '')).toBe('')
  })
})
