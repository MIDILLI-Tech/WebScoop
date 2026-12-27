<template>
  <v-dialog v-model="open" max-width="620" scrollable>
    <v-card>
      <v-card-title class="d-flex align-center bg-primary pl-6 pr-2 py-1">
        <v-icon icon="mdi-auto-fix" size="20" class="mr-2" />
        <span class="text-subtitle-1 font-weight-bold">{{ t('wizard.title') }}</span>
        <v-spacer />
        <v-btn icon="mdi-close" variant="text" size="small" :aria-label="t('common.close')" @click="open = false" />
      </v-card-title>

      <v-card-text class="px-6 pt-4">
        <p class="text-body-2 text-medium-emphasis mb-4">{{ t('wizard.intro') }}</p>

        <v-text-field
          v-model="url"
          :label="t('project.url')"
          placeholder="https://example.com"
          prepend-inner-icon="mdi-link"
          :error-messages="urlError ? [urlError] : []"
          @blur="autoFillName"
          @keydown.enter.prevent="createProject(true)"
        />
        <v-row>
          <v-col cols="12" sm="6">
            <v-text-field
              v-model="name"
              :label="t('project.name')"
              prepend-inner-icon="mdi-label-outline"
              hide-details
              @keydown.enter.prevent="createProject(true)"
            />
          </v-col>
          <v-col cols="12" sm="6">
            <v-text-field
              v-model="baseDir"
              :label="t('project.outputDir')"
              prepend-inner-icon="mdi-folder-outline"
              append-inner-icon="mdi-folder-open"
              readonly
              hide-details
              @click="selectBaseDir"
            />
          </v-col>
        </v-row>
        <div v-if="outputDir" class="text-caption text-medium-emphasis mt-1 output-path">
          {{ t('project.savePath') }}: {{ outputDir }}
        </div>

        <div class="text-subtitle-2 font-weight-bold mt-4 mb-1">{{ t('wizard.scopeTitle') }}</div>

        <v-row align="start" class="mb-2">
          <v-col cols="12" sm="4">
            <v-switch
              v-model="singlePage"
              :label="t('wizard.singlePage')"
              :hint="t('wizard.singlePageHint')"
              persistent-hint
              color="primary"
              class="mb-0"
            />
          </v-col>
          <v-col cols="12" sm="4">
            <v-switch
              v-model="downloadImages"
              :label="t('wizard.images')"
              :hint="t('wizard.imagesHint')"
              persistent-hint
              color="primary"
              class="mb-0"
            />
          </v-col>
          <v-col cols="12" sm="4">
            <v-switch
              v-model="downloadFiles"
              :label="t('wizard.files')"
              :hint="t('wizard.filesHint')"
              persistent-hint
              color="primary"
              class="mb-0"
            />
          </v-col>
        </v-row>
        <v-switch
          v-model="dynamicData"
          :label="t('wizard.dynamic')"
          :hint="t('wizard.dynamicHint')"
          persistent-hint
          color="primary"
          class="mb-2"
        />
        <v-switch
          v-if="!singlePage"
          v-model="useSitemap"
          :label="t('form.sitemap')"
          :hint="t('form.sitemapHint')"
          persistent-hint
          color="primary"
          class="mb-2"
        />
        <v-switch
          v-model="exportWarc"
          :label="t('form.warc')"
          :hint="t('form.warcHint')"
          persistent-hint
          color="primary"
          class="mb-3"
        />

        <v-select
          v-model="domainRestriction"
          :label="t('form.domainRestriction')"
          :items="domainOptions"
          :hint="t('wizard.domainHint')"
          persistent-hint
          class="mt-4 pt-2 mb-2"
        />
        <v-row v-if="domainRestriction === 'any'" class="mb-2">
          <v-col cols="6">
            <v-text-field
              v-model.number="maxExternalDepth"
              :label="t('form.maxExternalDepth')"
              :hint="t('form.maxExternalDepthHint')"
              persistent-hint
              type="number"
              min="0"
            />
          </v-col>
          <v-col cols="6">
            <v-text-field
              v-model.number="maxExternalPages"
              :label="t('form.maxExternalPages')"
              :hint="t('form.maxExternalPagesHint')"
              persistent-hint
              type="number"
              min="0"
            />
          </v-col>
        </v-row>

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
        <v-btn variant="text" color="primary" :disabled="creating" @click="createProject(false)">
          {{ t('wizard.create') }}
        </v-btn>
        <v-btn
          color="primary"
          variant="flat"
          prepend-icon="mdi-download"
          :loading="creating"
          @click="createProject(true)"
        >
          {{ t('wizard.createAndStart') }}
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
import { useDownloadStore } from '../stores/download-store'
import { projectOutputDir } from '../utils/output-dir'

const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.ico', '.avif', '.bmp']
// Typical downloadable files: archives, documents, installers and disk images.
const FILE_EXTENSIONS = [
  '.zip', '.rar', '.7z', '.tar', '.gz', '.bz2', '.xz',
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
  '.odt', '.ods', '.odp', '.csv', '.txt', '.rtf', '.epub',
  '.exe', '.msi', '.dmg', '.pkg', '.deb', '.rpm', '.apk', '.iso'
]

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
const downloadStore = useDownloadStore()

const url = ref('')
const name = ref('')
const singlePage = ref(false)
const downloadImages = ref(true)
const downloadFiles = ref(true)
const dynamicData = ref(false)
const useSitemap = ref(true)
const exportWarc = ref(false)
const baseDir = ref('')
const domainRestriction = ref<'same-host' | 'same-domain' | 'any'>('same-host')
const maxExternalDepth = ref(1)
const maxExternalPages = ref(25)
const concurrency = ref(4)
const urlError = ref('')
const createError = ref('')
const creating = ref(false)

const outputDir = computed(() => projectOutputDir(baseDir.value, projectName()))

const domainOptions = computed(() => [
  { title: t('form.sameHost'), value: 'same-host' },
  { title: t('form.sameDomain'), value: 'same-domain' },
  { title: t('form.anyDomain'), value: 'any' }
])

watch(
  () => props.modelValue,
  async (isOpen) => {
    if (!isOpen) return
    url.value = ''
    name.value = ''
    autoName = ''
    singlePage.value = false
    downloadImages.value = true
    downloadFiles.value = true
    dynamicData.value = false
    useSitemap.value = true
    exportWarc.value = false
    domainRestriction.value = 'same-host'
    maxExternalDepth.value = 1
    maxExternalPages.value = 25
    urlError.value = ''
    createError.value = ''
    concurrency.value = settingsStore.settings.defaultConcurrency || 4
    baseDir.value = settingsStore.settings.defaultOutputDir || (await window.api.getDownloadsPath())
  }
)

watch(url, () => {
  urlError.value = ''
})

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

// The name follows a corrected address until the user edits it.
let autoName = ''

function autoFillName(): void {
  if (name.value.trim() && name.value !== autoName) return
  const normalized = normalizeUrl(url.value)
  if (!normalized) return
  try {
    autoName = new URL(normalized).hostname
    name.value = autoName
  } catch {
    /* ignore */
  }
}

/** Entered name, or the host name of the URL when it is left empty. */
function projectName(): string {
  // Enter creates the project without leaving the address field
  if (name.value.trim() && name.value !== autoName) return name.value.trim()
  const normalized = normalizeUrl(url.value)
  return normalized ? new URL(normalized).hostname : name.value.trim()
}

async function selectBaseDir(): Promise<void> {
  try {
    const dir = await window.api.selectDirectory()
    if (dir) baseDir.value = dir
  } catch (err) {
    createError.value = err instanceof Error ? err.message : String(err)
  }
}

async function createProject(start: boolean): Promise<void> {
  if (creating.value) return
  urlError.value = ''
  createError.value = ''
  const normalizedUrl = normalizeUrl(url.value)
  if (!normalizedUrl) {
    urlError.value = t('wizard.urlError')
    return
  }

  const config: Record<string, unknown> = {
    concurrency: concurrency.value,
    useSitemap: useSitemap.value && !singlePage.value
  }
  if (singlePage.value) {
    config.maxDepth = 1
    config.maxPages = 1
  }
  const excludedExtensions = [
    ...(downloadImages.value ? [] : IMAGE_EXTENSIONS),
    ...(downloadFiles.value ? [] : FILE_EXTENSIONS)
  ]
  if (excludedExtensions.length > 0) {
    config.filters = {
      includePatterns: [],
      excludePatterns: [],
      includeExtensions: [],
      excludeExtensions: excludedExtensions,
      includeMimeTypes: [],
      excludeMimeTypes: []
    }
  }
  if (dynamicData.value) {
    config.enableJsRendering = true
    config.captureAjax = true
  }
  if (exportWarc.value) config.exportWarc = true
  if (domainRestriction.value !== 'same-host') {
    config.domainRestriction = domainRestriction.value
  }
  if (domainRestriction.value === 'any') {
    config.maxExternalDepth = Math.max(0, Number(maxExternalDepth.value) || 0)
    config.maxExternalPages = Math.max(0, Number(maxExternalPages.value) || 0)
  }

  creating.value = true
  try {
    const project = await projectStore.createProject({
      name: projectName(),
      url: normalizedUrl,
      outputDir: outputDir.value,
      config
    })
    open.value = false
    if (start) await downloadStore.startNewProject(project.id)
    router.push(`/project/${project.id}`)
  } catch (err) {
    createError.value = err instanceof Error ? err.message : String(err)
  } finally {
    creating.value = false
  }
}
</script>

<style scoped>
.output-path {
  overflow-wrap: anywhere;
}

/* Pull the slider value bubble down so its wedge tip meets the thumb */
:deep(.v-slider-thumb__label) {
  bottom: calc(var(--v-slider-thumb-size) / 2 - 6px) !important;
}
</style>
