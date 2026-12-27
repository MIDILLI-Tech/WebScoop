import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { expect, it, vi } from 'vitest'
import { useSettingsStore } from '../settings-store'

it('saves a waiting change at once when the window closes', async () => {
  setActivePinia(createPinia())
  const api = {
    getSettings: vi.fn().mockResolvedValue({ defaultOutputDir: '/d', respectRobotsTxt: true }),
    updateSettings: vi.fn().mockResolvedValue(undefined)
  }
  vi.stubGlobal('window', { api })
  const store = useSettingsStore()
  await store.load()
  store.flush() // loading schedules a save of its own
  api.updateSettings.mockClear()
  store.flush()
  expect(api.updateSettings).not.toHaveBeenCalled()

  store.settings.respectRobotsTxt = false
  await nextTick()
  store.flush()
  store.flush()
  expect(api.updateSettings).toHaveBeenCalledOnce()
  expect(api.updateSettings.mock.calls[0][0].respectRobotsTxt).toBe(false)
})
