import { describe, expect, it } from 'vitest'
import { applyPreset, matchPreset, PRESET_KEYS } from './presets'

const config = () => ({
  maxDepth: 5,
  maxPages: 0,
  enableJsRendering: false,
  captureAjax: false,
  filters: { includeExtensions: [] as string[], excludeExtensions: ['.zip'] }
})

describe('presets', () => {
  it('leaves nothing over when switching from any preset to any other', () => {
    for (const from of PRESET_KEYS) {
      for (const to of PRESET_KEYS) {
        const direct = config()
        applyPreset(direct, to)
        const switched = config()
        applyPreset(switched, from)
        applyPreset(switched, to)
        expect(switched).toEqual(direct)
        expect(matchPreset(switched)).toBe(to)
      }
    }
  })

  it('matches no preset for custom settings', () => {
    expect(matchPreset(config())).toBeNull()
  })
})
