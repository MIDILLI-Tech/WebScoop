import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'

type UpdateResult = Awaited<ReturnType<typeof window.api.checkForUpdates>>

// Shared so Settings and About show the same result.
const checking = ref(false)
const result = ref<UpdateResult | null>(null)

export function useUpdateCheck() {
  const { t } = useI18n()

  const status = computed<'none' | 'available' | 'failed' | 'latest'>(() => {
    if (!result.value) return 'none'
    if (result.value.available) return 'available'
    return result.value.error ? 'failed' : 'latest'
  })

  const message = computed(() => {
    if (status.value === 'available') return t('settings.updateAvailable', { version: result.value?.latest })
    if (status.value === 'failed') return t('settings.updateCheckFailed')
    if (status.value === 'latest') return t('settings.upToDate', { version: result.value?.current })
    return ''
  })

  const releaseUrl = computed(() => (status.value === 'available' && result.value?.url) || '')

  async function check(): Promise<void> {
    if (checking.value) return
    checking.value = true
    result.value = null
    try {
      result.value = await window.api.checkForUpdates()
    } catch (err) {
      result.value = { available: false, error: String(err) }
    } finally {
      checking.value = false
    }
  }

  return { checking, status, message, releaseUrl, check }
}
