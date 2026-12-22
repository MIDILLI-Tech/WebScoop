<template>
  <v-dialog v-model="open" max-width="620" scrollable>
    <v-card>
      <v-card-title class="d-flex align-center px-6 pt-4 pb-2">
        <v-icon icon="mdi-auto-fix" color="primary" class="mr-2" />
        <span class="text-subtitle-1 font-weight-bold">{{ t('wizard.title') }}</span>
        <v-spacer />
        <v-btn icon="mdi-close" variant="text" size="small" @click="open = false" />
      </v-card-title>

      <v-card-text class="px-6">
        <p class="text-body-2 text-grey-darken-1 mb-4">{{ t('wizard.intro') }}</p>

        <v-text-field
          v-model="url"
          :label="t('project.url')"
          placeholder="https://example.com"
          prepend-inner-icon="mdi-link"
          :error-messages="urlError ? [urlError] : []"
          @blur="autoFillName"
        />
        <v-text-field
          v-model="name"
          :label="t('project.name')"
          prepend-inner-icon="mdi-label-outline"
        />

        <div class="text-subtitle-2 font-weight-bold mt-2 mb-1">{{ t('wizard.scopeTitle') }}</div>

        <v-switch
          v-model="singlePage"
          :label="t('wizard.singlePage')"
          :hint="t('wizard.singlePageHint')"
          persistent-hint
          color="primary"
          class="mb-2"
        />
        <v-switch
          v-model="downloadImages"
          :label="t('wizard.images')"
          :hint="t('wizard.imagesHint')"
          persistent-hint
          color="primary"
          class="mb-2"
        />
        <v-switch
          v-model="dynamicData"
          :label="t('wizard.dynamic')"
          :hint="t('wizard.dynamicHint')"
          persistent-hint
          color="primary"
          class="mb-3"
        />

        <div class="d-flex align-center mt-8">
          <span class="text-body-2 mr-4" style="min-width: 160px">{{ t('form.concurrency') }}</span>
          <v-slider
            v-model="concurrency"
            :min="1"
            :max="20"
            :step="1"
            thumb-label="always"
            color="primary"
            hide-details
            class="flex-grow-1"
          />
          <span class="text-body-2 mono ml-2" style="min-width: 30px">{{ concurrency }}</span>
        </div>

        <v-alert v-if="createError" type="error" variant="tonal" density="compact" class="mt-3">
          {{ createError }}
        </v-alert>
      </v-card-text>

      <v-card-actions class="px-6 pb-4">
        <v-spacer />
        <v-btn variant="text" @click="open = false">{{ t('common.cancel') }}</v-btn>
        <v-btn
          color="primary"
          prepend-icon="mdi-check"
          :loading="creating"
          @click="createProject"
        >
          {{ t('wizard.create') }}
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useProjectStore } from '../stores/project-store'
import { useSettingsStore } from '../stores/settings-store'

const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.ico', '.avif', '.bmp']

const props = defineProps<{ modelValue: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()

const open = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit('update:modelValue', value)
})

const { t } = useI18n()
const router = useRouter()
const projectStore = useProjectStore()
const settingsStore = useSettingsStore()

const url = ref('')
const name = ref('')
const singlePage = ref(false)
const downloadImages = ref(true)
const dynamicData = ref(false)
const concurrency = ref(4)
const urlError = ref('')
const createError = ref('')
const creating = ref(false)

watch(
  () => props.modelValue,
  (isOpen) => {
    if (!isOpen) return
    url.value = ''
    name.value = ''
    singlePage.value = false
    downloadImages.value = true
    dynamicData.value = false
    urlError.value = ''
    createError.value = ''
    concurrency.value = settingsStore.settings.defaultConcurrency || 4
  }
)

function normalizeUrl(raw: string): string | null {
  const value = raw.trim()
  if (!value) return null
  const candidate = /^https?:\/\//i.test(value) ? value : `https://${value}`
  try {
    const parsed = new URL(candidate)
    if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname) return null
    return candidate
  } catch {
    return null
  }
}

function autoFillName(): void {
  if (name.value.trim()) return
  const normalized = normalizeUrl(url.value)
  if (!normalized) return
  try {
    name.value = new URL(normalized).hostname
  } catch {
    /* ignore */
  }
}

async function createProject(): Promise<void> {
  urlError.value = ''
  createError.value = ''
  const normalizedUrl = normalizeUrl(url.value)
  if (!normalizedUrl) {
    urlError.value = t('wizard.urlError')
    return
  }

  let projectName = name.value.trim()
  if (!projectName) {
    try {
      projectName = new URL(normalizedUrl).hostname
    } catch {
      projectName = normalizedUrl
    }
  }

  const config: Record<string, unknown> = { concurrency: concurrency.value }
  if (singlePage.value) {
    config.maxDepth = 1
    config.maxPages = 1
  }
  if (!downloadImages.value) {
    config.filters = {
      includePatterns: [],
      excludePatterns: [],
      includeExtensions: [],
      excludeExtensions: [...IMAGE_EXTENSIONS],
      includeMimeTypes: [],
      excludeMimeTypes: []
    }
  }
  if (dynamicData.value) {
    config.enableJsRendering = true
    config.captureAjax = true
  }

  creating.value = true
  try {
    const project = await projectStore.createProject({
      name: projectName,
      url: normalizedUrl,
      outputDir: '',
      config
    })
    open.value = false
    router.push(`/project/${project.id}`)
  } catch (err) {
    createError.value = err instanceof Error ? err.message : String(err)
  } finally {
    creating.value = false
  }
}
</script>

<style scoped>
/* Pull the slider value bubble down so its wedge tip meets the thumb */
:deep(.v-slider-thumb__label) {
  bottom: calc(var(--v-slider-thumb-size) / 2 - 6px) !important;
}
</style>
