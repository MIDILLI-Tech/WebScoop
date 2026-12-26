<template>
  <v-container class="py-8 text-center" style="max-width: 600px">
    <h1 class="mb-4"><AppLogo :height="96" /></h1>
    <div class="text-body-1 mb-2">v{{ version }}</div>

    <!-- Updates -->
    <div class="mb-4">
      <div v-if="message" class="d-flex align-center justify-center ga-1 mb-2 text-body-2" role="status">
        <v-icon :icon="statusIcon.icon" :color="statusIcon.color" size="18" />
        <span>{{ message }}</span>
      </div>
      <v-btn v-if="releaseUrl" color="primary" class="mr-2" prepend-icon="mdi-open-in-new" @click="openRelease">
        {{ t('settings.openReleasePage') }}
      </v-btn>
      <v-btn variant="tonal" color="primary" prepend-icon="mdi-refresh" :loading="checking" @click="check">
        {{ t('settings.checkNow') }}
      </v-btn>
    </div>

    <div class="text-body-2 mb-4">
      <span>{{ t('about.desc') }}</span>
      <br />
      <a href="https://webscoop.midilli.tech" target="_blank" rel="noopener" class="text-primary font-weight-bold">webscoop.midilli.tech</a>
    </div>
    <v-divider class="my-4" />
    <div class="text-caption text-medium-emphasis">
      &copy; 2026 - current MIDILLI Tech &amp; WebScoop contributors
    </div>
  </v-container>
</template>

<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import AppLogo from '../components/AppLogo.vue'
import { useUpdateCheck } from '../composables/useUpdateCheck'
import { useSettingsStore } from '../stores/settings-store'

const { t } = useI18n()
const settingsStore = useSettingsStore()
const { checking, status, message, releaseUrl, check } = useUpdateCheck()
const version = __APP_VERSION__ || 'dev'

const statusIcon = computed(() => {
  if (status.value === 'available') return { icon: 'mdi-arrow-up-circle', color: 'info' }
  if (status.value === 'failed') return { icon: 'mdi-alert-circle-outline', color: 'warning' }
  return { icon: 'mdi-check-circle', color: 'success' }
})

function openRelease(): void {
  window.api.openExternal(releaseUrl.value).catch(() => {})
}

onMounted(() => {
  // Automatic checks follow the user's setting; the button always works.
  if (status.value === 'none' && settingsStore.settings.checkForUpdates) check()
})
</script>
