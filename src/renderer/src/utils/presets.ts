export type PresetKey = 'full' | 'webapp' | 'images' | 'single' | 'docs'

interface PresetConfig {
  maxDepth: number
  maxPages: number
  enableJsRendering: boolean
  captureAjax: boolean
  useSitemap?: boolean
  filters: { includeExtensions: string[]; excludeExtensions: string[] }
}

function preset(
  maxDepth: number,
  overrides: Partial<Omit<PresetConfig, 'maxDepth' | 'filters'>> = {},
  includeExtensions: string[] = []
): PresetConfig {
  return {
    maxDepth,
    maxPages: 0,
    enableJsRendering: false,
    captureAjax: false,
    useSitemap: false,
    ...overrides,
    filters: { includeExtensions, excludeExtensions: [] }
  }
}

/** Every preset sets every field, so nothing is left over from another one. */
const PRESETS: Record<PresetKey, PresetConfig> = {
  full: preset(10, { useSitemap: true }),
  // Render pages with a real browser and keep XHR/fetch responses.
  webapp: preset(10, { enableJsRendering: true, captureAjax: true, useSitemap: true }),
  images: preset(3, {}, ['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp']),
  // Only the start page (plus its assets): cap page count AND depth.
  single: preset(1, { maxPages: 1 }),
  docs: preset(5, {}, ['.html', '.htm', '.pdf', '.doc', '.docx', '.txt'])
}

export const PRESET_KEYS = Object.keys(PRESETS) as PresetKey[]

export function applyPreset(config: PresetConfig, key: PresetKey): void {
  const { filters, ...rest } = PRESETS[key]
  Object.assign(config, rest)
  config.filters.includeExtensions = [...filters.includeExtensions]
  config.filters.excludeExtensions = []
}

/**
 * The preset whose values the config currently has, if any. The sitemap is left
 * out: projects from older versions do not have it.
 */
export function matchPreset(config: PresetConfig): PresetKey | null {
  const same = (a: string[], b: string[]): boolean => a.length === b.length && a.every((v) => b.includes(v))
  return (
    PRESET_KEYS.find((key) => {
      const p = PRESETS[key]
      return (
        Number(config.maxDepth) === p.maxDepth &&
        Number(config.maxPages) === p.maxPages &&
        config.enableJsRendering === p.enableJsRendering &&
        config.captureAjax === p.captureAjax &&
        same(config.filters.includeExtensions, p.filters.includeExtensions) &&
        same(config.filters.excludeExtensions, p.filters.excludeExtensions)
      )
    }) ?? null
  )
}
