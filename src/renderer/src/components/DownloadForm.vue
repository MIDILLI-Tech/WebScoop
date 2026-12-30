<template>
  <v-card flat class="pa-3">
    <!-- Live-crawl notice -->
    <v-alert
      v-if="crawlActive"
      type="info"
      variant="tonal"
      density="compact"
      class="mb-4"
      icon="mdi-information-outline"
    >
      {{ t('form.liveNotice') }}
    </v-alert>

    <!-- URL + Name row -->
    <v-row>
      <v-col cols="12">
        <v-text-field
          v-model="form.url"
          :label="t('project.url')"
          :hint="t('project.urlHint')"
          :error-messages="isDirty && !urlValid ? t('form.urlNeeded') : undefined"
          persistent-hint
          prepend-inner-icon="mdi-link"
          placeholder="https://example.com"
          @blur="completeUrl"
        />
      </v-col>
      <v-col cols="6">
        <v-text-field
          v-model="form.name"
          :label="t('project.name')"
          prepend-inner-icon="mdi-label-outline"
          hide-details
        />
      </v-col>
      <v-col cols="6">
        <v-text-field
          v-model="form.baseDir"
          :label="t('project.outputDir')"
          prepend-inner-icon="mdi-folder-outline"
          readonly
          hide-details
          @click="selectBaseDir"
        >
          <template #append-inner>
            <v-btn size="small" variant="text" icon="mdi-folder-open" @click.stop="selectBaseDir" />
          </template>
        </v-text-field>
      </v-col>
      <v-col v-if="computedOutputDir" cols="12">
        <div class="text-caption text-medium-emphasis d-flex align-center">
          <v-icon icon="mdi-information-outline" size="14" class="mr-1" />
          <span>{{ t('project.savePath') }}: <strong>{{ computedOutputDir }}</strong></span>
        </div>
      </v-col>
    </v-row>

    <!-- Quick Presets -->
    <div class="mt-2">
      <span class="text-caption text-medium-emphasis">{{ t('form.presets') }}</span>
      <div class="d-flex flex-wrap ga-2 mt-1">
        <v-tooltip
          v-for="preset in presets"
          :key="preset.key"
          location="bottom"
          max-width="320"
          open-delay="250"
          content-class="info-tooltip"
        >
          <template #activator="{ props: tooltipProps }">
            <v-chip
              v-bind="tooltipProps"
              size="small"
              :variant="activePreset === preset.key ? 'flat' : 'outlined'"
              :color="activePreset === preset.key ? 'primary' : undefined"
              @click="usePreset(preset)"
            >
              {{ preset.label }}
            </v-chip>
          </template>
          <div class="font-weight-bold mb-1">{{ preset.label }}</div>
          <div>{{ preset.hint }}</div>
        </v-tooltip>
      </div>
    </div>
    <v-divider class="mt-4 mb-2" />

    <v-snackbar v-model="showPresetNotice" color="success" timeout="6000">
      <div class="font-weight-bold">{{ t('form.presetApplied', { name: loadedPreset?.label }) }}</div>
      <div>{{ loadedPreset?.hint }}</div>
    </v-snackbar>

    <!-- Tabbed options -->
    <v-tabs v-model="activeTab" color="primary" density="compact" class="tabs-highlight">
      <v-tab v-for="item in tabs" :key="item.value" :value="item.value" :prepend-icon="item.icon">
        {{ item.label }}
        <span v-if="item.active" class="tab-dot" role="img" :aria-label="t('form.tabInUse')" :title="t('form.tabInUse')" />
      </v-tab>
    </v-tabs>

    <v-window v-model="activeTab" class="mt-4">
      <!-- General Tab: what gets downloaded -->
      <v-window-item value="general" class="pt-3">
        <v-row>
          <v-col cols="6" sm="3">
            <v-text-field v-model.number="form.config.maxDepth" :label="t('form.maxDepth')" :hint="t('form.maxDepthHint')" persistent-hint type="number" min="0" />
          </v-col>
          <v-col cols="6" sm="3">
            <v-text-field v-model.number="form.config.maxPages" :label="t('form.maxPages')" :hint="t('form.maxPagesHint')" persistent-hint type="number" min="0" />
          </v-col>
          <v-col cols="12" sm="6">
            <v-select
              v-model="form.config.domainRestriction"
              :label="t('form.domainRestriction')"
              :items="domainOptions"
            />
          </v-col>
          <template v-if="form.config.domainRestriction === 'any'">
            <v-col cols="6" sm="3">
              <v-text-field
                v-model.number="form.config.maxExternalDepth"
                :label="t('form.maxExternalDepth')"
                :hint="t('form.maxExternalDepthHint')"
                persistent-hint
                type="number"
                min="0"
              />
            </v-col>
            <v-col cols="6" sm="3">
              <v-text-field
                v-model.number="form.config.maxExternalPages"
                :label="t('form.maxExternalPages')"
                :hint="t('form.maxExternalPagesHint')"
                persistent-hint
                type="number"
                min="0"
              />
            </v-col>
          </template>
          <v-col cols="12" class="pt-5">
            <div class="d-flex align-center">
              <span class="text-body-2 mr-4" style="min-width: 160px">
                {{ t('form.concurrency') }}
              </span>
              <v-slider
                v-model="form.config.concurrency"
                :min="1"
                :max="20"
                :step="1"
                thumb-label="always"
                color="primary"
                hide-details
                class="flex-grow-1"
              />
              <span class="text-body-2 ml-2 mono" style="min-width: 30px">
                {{ form.config.concurrency }}
              </span>
            </div>
          </v-col>
          <v-col cols="12">
            <v-switch
              v-model="form.config.useSitemap"
              :label="t('form.sitemap')"
              :hint="t('form.sitemapHint')"
              persistent-hint
              color="primary"
            />
          </v-col>
          <v-col cols="12">
            <v-switch
              v-model="form.config.exportWarc"
              :label="t('form.warc')"
              :hint="t('form.warcHint')"
              persistent-hint
              color="primary"
            />
          </v-col>
        </v-row>
      </v-window-item>

      <!-- Filters Tab: common choices first, regex last -->
      <v-window-item value="filters" class="pt-3">
        <v-row>
          <v-col cols="6">
            <v-combobox
              v-model="form.config.filters.includeExtensions"
              :label="t('form.includeExtensions')"
              variant="outlined"
              multiple
              chips
              closable-chips
              placeholder=".html, .css, .js, .png"
            />
          </v-col>
          <v-col cols="6">
            <v-combobox
              v-model="form.config.filters.excludeExtensions"
              :label="t('form.excludeExtensions')"
              variant="outlined"
              multiple
              chips
              closable-chips
              placeholder=".zip, .exe, .msi"
            />
          </v-col>
          <v-col cols="6" sm="3">
            <v-text-field v-model.number="form.config.maxFileSize" :label="t('form.maxFileSize')" :hint="t('form.maxFileSizeHint')" persistent-hint type="number" min="0" suffix="MB" />
          </v-col>
          <v-col cols="12" class="py-0" />
          <v-col cols="6">
            <v-textarea v-model="includePatterns" :label="t('form.includePatterns')" rows="3" auto-grow variant="outlined" :hint="t('form.patternsHint')" persistent-hint placeholder="/docs/&#10;/blog/2026/" />
          </v-col>
          <v-col cols="6">
            <v-textarea v-model="excludePatterns" :label="t('form.excludePatterns')" rows="3" auto-grow variant="outlined" :hint="t('form.patternsHint')" persistent-hint placeholder="/archive/&#10;\?print=" />
          </v-col>
        </v-row>
      </v-window-item>

      <!-- Dynamic Content Tab -->
      <v-window-item value="js" class="pt-3">
        <v-row>
          <v-col cols="12">
            <v-switch
              v-model="form.config.enableJsRendering"
              :label="t('form.enableJs')"
              :hint="t('form.enableJsHint')"
              persistent-hint
              color="primary"
            />
          </v-col>
          <template v-if="form.config.enableJsRendering">
            <v-col cols="6" sm="3">
              <v-text-field
                v-model.number="form.config.jsRenderWaitTime"
                :label="t('form.jsWaitTime')"
                type="number"
                min="0"
                suffix="ms"
              />
            </v-col>
            <v-col cols="12">
              <v-switch
                v-model="form.config.captureAjax"
                :label="t('form.captureAjax')"
                :hint="t('form.captureAjaxHint')"
                persistent-hint
                color="primary"
                class="mb-2"
              />
              <v-alert
                v-if="!chromiumDetected"
                type="warning"
                density="compact"
                variant="tonal"
                class="mt-2"
              >
                <div class="d-flex align-center">
                  <span>{{ t('form.chromiumNotFound') }}</span>
                  <v-btn size="small" variant="text" class="ml-2" @click="detectChromium">
                    {{ t('settings.chromiumDetect') }}
                  </v-btn>
                </div>
              </v-alert>
              <v-alert v-else type="success" density="compact" variant="tonal" class="mt-2">
                {{ t('form.chromiumDetected', { path: chromiumPath }) }}
              </v-alert>
            </v-col>
          </template>
        </v-row>
      </v-window-item>

      <!-- Auth Tab -->
      <v-window-item value="auth" class="pt-3">
        <v-row>
          <v-col cols="12">
            <v-select
              v-model="authType"
              :label="t('form.authType')"
              :items="authOptions"
            />
          </v-col>
          <template v-if="authType === 'basic'">
            <v-col cols="6">
              <v-text-field v-model="form.config.auth.username" :label="t('form.username')" />
            </v-col>
            <v-col cols="6">
              <v-text-field v-model="form.config.auth.password" :label="t('form.password')" type="password" />
            </v-col>
          </template>
          <template v-if="authType === 'cookie'">
            <v-col cols="12">
              <v-textarea
                v-model="form.config.auth.cookies"
                :label="t('form.cookies')"
                :hint="t('form.cookiesHint')"
                persistent-hint
                rows="3"
              />
            </v-col>
          </template>
          <template v-if="authType === 'form-login'">
            <v-col cols="8">
              <v-text-field v-model="form.config.auth.loginUrl" :label="t('form.loginUrl')" placeholder="https://example.com/login" hide-details />
            </v-col>
            <v-col cols="4" class="d-flex align-center">
              <v-btn color="secondary" prepend-icon="mdi-open-in-new" @click="openLoginWindow">
                {{ t('form.openLoginWindow') }}
              </v-btn>
            </v-col>
            <v-col cols="12">
              <v-alert type="info" density="compact" variant="tonal">
                {{ t('form.loginWindowHint') }}
              </v-alert>
            </v-col>
            <v-col v-if="form.config.auth.cookies" cols="12">
              <v-alert type="success" density="compact" variant="tonal">
                {{ t('form.cookiesCaptured', { count: form.config.auth.cookies.split(';').filter(Boolean).length }) }}
              </v-alert>
            </v-col>
          </template>
        </v-row>
      </v-window-item>

      <!-- Schedule Tab -->
      <v-window-item value="schedule" class="pt-3">
        <ScheduleManager :project-id="projectId" v-model="form.schedule" @valid="scheduleValid = $event" />
      </v-window-item>

      <!-- Advanced Tab: speed, errors and identification -->
      <v-window-item value="advanced" class="pt-3">
        <v-row>
          <v-col cols="6" sm="4">
            <v-text-field v-model.number="form.config.requestDelay" :label="t('form.requestDelay')" type="number" min="0" suffix="ms" />
            <v-tooltip activator="parent" location="top" max-width="320" open-delay="400" content-class="info-tooltip">
              {{ t('form.requestDelayHint') }}
            </v-tooltip>
          </v-col>
          <v-col cols="6" sm="4">
            <v-text-field v-model.number="form.config.downloadSpeedLimit" :label="t('form.downloadSpeedLimit')" type="number" min="0" suffix="KB/s" />
            <v-tooltip activator="parent" location="top" max-width="320" open-delay="400" content-class="info-tooltip">
              {{ t('form.downloadSpeedLimitHint') }}
            </v-tooltip>
          </v-col>
          <v-col cols="6" sm="4">
            <v-text-field v-model.number="form.config.timeout" :label="t('form.timeout')" type="number" min="1" suffix="s" />
            <v-tooltip activator="parent" location="top" max-width="320" open-delay="400" content-class="info-tooltip">
              {{ t('form.timeoutHint') }}
            </v-tooltip>
          </v-col>
          <v-col cols="6" sm="4">
            <v-text-field v-model.number="form.config.retries" :label="t('form.retries')" type="number" min="0" max="10" />
            <v-tooltip activator="parent" location="top" max-width="320" open-delay="400" content-class="info-tooltip">
              {{ t('form.retriesHint') }}
            </v-tooltip>
          </v-col>
          <v-col cols="6" sm="4">
            <v-text-field v-model.number="form.config.retryDelay" :label="t('form.retryDelay')" type="number" min="0" suffix="ms" />
            <v-tooltip activator="parent" location="top" max-width="320" open-delay="400" content-class="info-tooltip">
              {{ t('form.retryDelayHint') }}
            </v-tooltip>
          </v-col>
          <v-col cols="12">
            <v-text-field v-model="form.config.userAgent" :label="t('form.userAgent')" />
            <v-tooltip activator="parent" location="top" max-width="320" open-delay="400" content-class="info-tooltip">
              {{ t('form.userAgentHint') }}
            </v-tooltip>
          </v-col>
          <v-col cols="12">
            <v-textarea
              v-model="allowedAssetDomains"
              :label="t('form.allowedAssetDomains')"
              rows="2"
              auto-grow
              variant="outlined"
              :hint="t('form.allowedAssetDomainsHint')"
              persistent-hint
              placeholder="cdn.optimole.com&#10;cdn.jsdelivr.net"
            />
          </v-col>
          <v-col cols="12">
            <v-switch
              v-model="form.config.respectRobotsTxt"
              :label="t('form.respectRobots')"
              :hint="t('form.respectRobotsHint')"
              persistent-hint
              color="primary"
            />
            <v-alert
              v-if="!form.config.respectRobotsTxt"
              type="warning"
              density="compact"
              variant="tonal"
              class="mt-2"
            >
              {{ t('form.ignoreRobotsWarning') }}
            </v-alert>
          </v-col>
        </v-row>
      </v-window-item>
    </v-window>

    <!-- Action buttons (sticky so they stay reachable on long tabs) -->
    <div class="action-bar d-flex ga-2">
      <v-btn
        v-if="!crawlActive"
        color="primary"
        prepend-icon="mdi-download"
        :loading="saving"
        :disabled="!canSave"
        @click="saveAndStart"
      >
        {{ t('project.start') }}
      </v-btn>
      <v-btn
        variant="outlined"
        prepend-icon="mdi-content-save-outline"
        :loading="saving"
        :disabled="!canSave || !isDirty"
        @click="saveProject"
      >
        {{ t('form.saveSettings') }}
      </v-btn>
      <v-spacer />
      <span v-if="formInitialized && !urlValid" class="text-caption text-error align-self-center">
        {{ t('form.urlNeeded') }}
      </span>
      <span v-else-if="!scheduleValid" class="text-caption text-error align-self-center">
        {{ t('schedule.invalid') }}
      </span>
      <span v-else-if="isDirty" class="text-caption text-warning align-self-center">
        {{ t('form.unsavedHint') }}
      </span>
    </div>

    <v-snackbar v-model="showSaved" color="success" timeout="2000">
      {{ t('settings.saved') }}
    </v-snackbar>
    <v-snackbar v-model="showError" color="error" timeout="4000">
      {{ saveError }}
    </v-snackbar>
  </v-card>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { useSettingsStore } from '../stores/settings-store'
import { projectOutputDir } from '../utils/output-dir'
import { normalizeUrl, removeDoubledScheme } from '../utils/web-url'
import { bytesToMb, mbToBytes } from '../utils/file-size'
import { applyPreset, matchPreset, type PresetKey } from '../utils/presets'
import { useProjectStore } from '../stores/project-store'
import { useDownloadStore } from '../stores/download-store'
import ScheduleManager from './ScheduleManager.vue'

const { t } = useI18n()
const settingsStore = useSettingsStore()
const projectStore = useProjectStore()
const downloadStore = useDownloadStore()

const props = defineProps<{
  projectId: string
}>()

const emit = defineEmits<{
  saved: []
  started: []
  unsavedChanged: [value: boolean]
}>()

const activeTab = ref('general')
const saving = ref(false)
const showSaved = ref(false)
const saveError = ref('')
const showError = computed({
  get: () => !!saveError.value,
  set: (val: boolean) => { if (!val) saveError.value = '' }
})
const crawlActive = computed(
  () => downloadStore.isRunning(props.projectId) || downloadStore.isPaused(props.projectId)
)

const urlValid = computed(() => normalizeUrl(form.value.url) !== null)
const scheduleValid = ref(true)
const canSave = computed(() => urlValid.value && scheduleValid.value)
const chromiumDetected = ref(false)
const chromiumPath = ref('')
const formInitialized = ref(false)
const savedSnapshot = ref('')
const savedOutputDir = ref('')
const savedFolderKey = ref('')
const isDirty = ref(false)
let liveSyncTimer: ReturnType<typeof setTimeout> | null = null

const form = ref({
  name: '',
  url: 'https://',
  baseDir: '',
  config: {
    maxDepth: 5,
    maxPages: 0,
    maxFileSize: 100,
    concurrency: 4,
    requestDelay: 100,
    downloadSpeedLimit: 0,
    timeout: 30,
    userAgent: 'WebScoop/1.0 (https://github.com/MIDILLI-Tech/webscoop)',
    respectRobotsTxt: true,
    useSitemap: false,
    enableJsRendering: false,
    jsRenderWaitTime: 3000,
    captureAjax: false,
    exportWarc: false,
    domainRestriction: 'same-host' as 'same-host' | 'same-domain' | 'any',
    allowedAssetDomains: [] as string[],
    maxExternalDepth: 1,
    maxExternalPages: 25,
    filters: {
      includePatterns: [] as string[],
      excludePatterns: [] as string[],
      includeExtensions: [] as string[],
      excludeExtensions: [] as string[],
      includeMimeTypes: [] as string[],
      excludeMimeTypes: [] as string[]
    },
    auth: {
      type: 'none' as string,
      username: '',
      password: '',
      cookies: '',
      loginUrl: '',
      headers: {} as Record<string, string>
    },
    retries: 3,
    retryDelay: 1000
  },
  schedule: {
    enabled: false,
    cron: '',
    incrementalOnly: false
  }
})

const includePatterns = computed({
  get: () => form.value.config.filters.includePatterns.join('\n'),
  set: (val: string) => { form.value.config.filters.includePatterns = val.split('\n').filter(Boolean) }
})

const excludePatterns = computed({
  get: () => form.value.config.filters.excludePatterns.join('\n'),
  set: (val: string) => { form.value.config.filters.excludePatterns = val.split('\n').filter(Boolean) }
})

const allowedAssetDomains = computed({
  get: () => (form.value.config.allowedAssetDomains ?? []).join('\n'),
  set: (val: string) => {
    form.value.config.allowedAssetDomains = val
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
  }
})

const authType = computed({
  get: () => form.value.config.auth.type,
  set: (val: string) => { form.value.config.auth.type = val }
})

const domainOptions = computed(() => [
  { title: t('form.sameHost'), value: 'same-host' },
  { title: t('form.sameDomain'), value: 'same-domain' },
  { title: t('form.anyDomain'), value: 'any' }
])

const authOptions = computed(() => [
  { title: t('form.authNone'), value: 'none' },
  { title: t('form.authBasic'), value: 'basic' },
  { title: t('form.authCookie'), value: 'cookie' },
  { title: t('form.authFormLogin'), value: 'form-login' }
])

interface PresetInfo {
  key: PresetKey
  label: string
  hint: string
}

const presets = computed<PresetInfo[]>(() => [
  { key: 'full', label: t('form.presetFullSite'), hint: t('form.presetFullSiteHint') },
  { key: 'webapp', label: t('form.presetWebApp'), hint: t('form.presetWebAppHint') },
  { key: 'images', label: t('form.presetImagesOnly'), hint: t('form.presetImagesOnlyHint') },
  { key: 'single', label: t('form.presetSinglePage'), hint: t('form.presetSinglePageHint') },
  { key: 'docs', label: t('form.presetDocuments'), hint: t('form.presetDocumentsHint') }
])

/** `active` marks tabs whose settings change the download, so none is overlooked. */
const tabs = computed(() => {
  const { filters, auth, enableJsRendering } = form.value.config
  const hasFilters = [
    filters.includePatterns,
    filters.excludePatterns,
    filters.includeExtensions,
    filters.excludeExtensions
  ].some((list) => list.length > 0)
  return [
    { value: 'general', icon: 'mdi-tune', label: t('form.general'), active: false },
    { value: 'filters', icon: 'mdi-filter-outline', label: t('form.filters'), active: hasFilters },
    { value: 'js', icon: 'mdi-language-javascript', label: t('form.jsRendering'), active: enableJsRendering },
    { value: 'auth', icon: 'mdi-lock-outline', label: t('form.auth'), active: auth.type !== 'none' },
    { value: 'schedule', icon: 'mdi-calendar-clock', label: t('form.schedule'), active: form.value.schedule.enabled },
    { value: 'advanced', icon: 'mdi-wrench-outline', label: t('form.advanced'), active: false }
  ]
})

const activePreset = computed(() => matchPreset(form.value.config))
const loadedPreset = ref<PresetInfo | null>(null)
const showPresetNotice = ref(false)

function usePreset(preset: PresetInfo): void {
  applyPreset(form.value.config, preset.key)
  loadedPreset.value = preset
  showPresetNotice.value = true
}

onMounted(async () => {
  const stored = await projectStore.loadProject(props.projectId)
  if (stored) {
    // A copy: edits must not reach the project list before they are saved
    const project = serializeForIpc(stored)
    form.value.name = project.name
    form.value.url = project.url
    savedOutputDir.value = project.outputDir
    // Extract baseDir from existing outputDir (parent of project subfolder)
    if (project.outputDir) {
      const lastSep = Math.max(project.outputDir.lastIndexOf('/'), project.outputDir.lastIndexOf('\\'))
      form.value.baseDir = lastSep > 0 ? project.outputDir.substring(0, lastSep) : project.outputDir
    }
    if (project.config) {
      Object.assign(form.value.config, project.config)
      // Convert maxFileSize from bytes to MB for display
      form.value.config.maxFileSize = bytesToMb(project.config.maxFileSize ?? 104857600)
      form.value.config.timeout = (project.config.timeout || 30000) / 1000
      if (project.config.auth) Object.assign(form.value.config.auth, project.config.auth)
      if (project.config.filters) Object.assign(form.value.config.filters, project.config.filters)
    }
    if (project.schedule) Object.assign(form.value.schedule, project.schedule)
  }

  // Set default baseDir from settings if not set
  if (!form.value.baseDir) {
    form.value.baseDir = settingsStore.settings.defaultOutputDir || await window.api.getDownloadsPath()
  }

  // Use saved Chromium path first; only auto-detect if missing.
  chromiumPath.value = settingsStore.settings.chromiumPath || ''
  chromiumDetected.value = !!chromiumPath.value
  if (!chromiumDetected.value) {
    try {
      const path = await settingsStore.detectChromium()
      chromiumDetected.value = !!path
      chromiumPath.value = path
    } catch {
      // Keep form usable even if chromium detect fails.
    }
  }
  rememberFolder(savedOutputDir.value)
  markSavedSnapshot()
  formInitialized.value = true
})

/**
 * Full output directory: baseDir / sanitized project name. The saved folder
 * stays while neither changes; it may have a number (site_2) to be unique.
 */
const computedOutputDir = computed(() =>
  savedOutputDir.value && savedFolderKey.value === folderKey()
    ? savedOutputDir.value
    : projectOutputDir(form.value.baseDir, form.value.name)
)

function folderKey(): string {
  return JSON.stringify([form.value.baseDir.trim(), form.value.name.trim()])
}

function rememberFolder(outputDir: string | undefined): void {
  savedOutputDir.value = outputDir ?? ''
  savedFolderKey.value = folderKey()
}

// The name follows the address while it is typed, until the user edits it.
let autoName = ''

function autoFillName(): void {
  const normalizedName = (form.value.name || '').trim()
  const canAutoFill = !normalizedName || normalizedName === autoName || normalizedName === 'New Project' || normalizedName === 'Untitled Project'
  if (!canAutoFill || !form.value.url) return
  try {
    const url = new URL(form.value.url)
    if (!url.hostname) return
    autoName = url.hostname
    form.value.name = autoName
  } catch { /* skip */ }
}

/** Not while typing: the text would move under the cursor. */
function completeUrl(): void {
  const complete = normalizeUrl(form.value.url)
  if (complete && complete !== form.value.url) form.value.url = complete
  autoFillName()
}

async function selectBaseDir(): Promise<void> {
  try {
    const dir = await window.api.selectDirectory()
    if (dir) form.value.baseDir = dir
  } catch (err) {
    downloadStore.reportError(err)
  }
}

async function detectChromium(): Promise<void> {
  try {
    const path = await settingsStore.detectChromium()
    chromiumDetected.value = !!path
    chromiumPath.value = path
  } catch (err) {
    downloadStore.reportError(err)
  }
}

async function openLoginWindow(): Promise<void> {
  const loginUrl = form.value.config.auth.loginUrl || form.value.url
  if (!loginUrl) return
  try {
    const cookies = await window.api.captureAuthCookies(loginUrl, form.value.url || undefined)
    if (cookies) {
      // Keep auth.type as-is: the crawler also sends the cookies of a form
      // login, and switching to 'cookie' would yank the user out of the
      // form-login section before they see the success alert.
      form.value.config.auth.cookies = cookies
    }
  } catch (err) {
    downloadStore.reportError(err)
  }
}

function buildConfig(): any {
  return {
    ...form.value.config,
    maxFileSize: mbToBytes(form.value.config.maxFileSize),
    // An emptied field means the default, not "wait forever"
    timeout: (form.value.config.timeout || 30) * 1000
  }
}

function serializeForIpc<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function buildSnapshot(): string {
  const snapshot = {
    name: (form.value.name || '').trim(),
    url: (form.value.url || '').trim(),
    baseDir: (form.value.baseDir || '').trim(),
    config: serializeForIpc(buildConfig()),
    schedule: serializeForIpc(form.value.schedule)
  }
  return JSON.stringify(snapshot)
}

function markSavedSnapshot(): void {
  savedSnapshot.value = buildSnapshot()
  isDirty.value = false
  emit('unsavedChanged', false)
}

function emitUnsavedState(): void {
  if (!formInitialized.value) return
  const dirty = buildSnapshot() !== savedSnapshot.value
  isDirty.value = dirty
  emit('unsavedChanged', dirty)
}

function buildProjectPayload(): {
  name: string
  url: string
  outputDir: string
  config: any
  schedule: any
} {
  const name = form.value.name.trim()
  const url = form.value.url.trim()
  const baseDir = form.value.baseDir.trim()

  if (!url) {
    throw new Error('Project URL is empty')
  }

  try {
    const parsed = new URL(url)
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new Error('Only http and https URLs are supported')
    }
  } catch (err: any) {
    throw new Error(`Invalid URL: ${err?.message || String(err)}`, { cause: err })
  }

  if (!baseDir) {
    throw new Error('Please choose a base output directory')
  }

  const finalName = name || 'project'
  const outputDir = computedOutputDir.value || projectOutputDir(baseDir, finalName)

  return {
    name: finalName,
    url,
    outputDir,
    config: serializeForIpc(buildConfig()),
    schedule: serializeForIpc(form.value.schedule)
  }
}

async function saveProject(): Promise<void> {
  completeUrl()
  saving.value = true
  try {
    saveError.value = ''
    await projectStore.updateProject(props.projectId, buildProjectPayload())
    rememberFolder(projectStore.getProjectById(props.projectId)?.outputDir)
    markSavedSnapshot()
    showSaved.value = true
    emit('saved')
  } catch (err: any) {
    saveError.value = err?.message || String(err)
  } finally {
    saving.value = false
  }
}

async function saveAndStart(): Promise<void> {
  completeUrl()
  saving.value = true
  try {
    saveError.value = ''
    await projectStore.updateProject(props.projectId, buildProjectPayload())
    rememberFolder(projectStore.getProjectById(props.projectId)?.outputDir)
    markSavedSnapshot()
    await downloadStore.startCrawl(props.projectId)
    emit('started')
  } catch (err: any) {
    saveError.value = err?.message || String(err)
  } finally {
    saving.value = false
  }
}

watch(form, () => {
  emitUnsavedState()
}, { deep: true })

watch(() => form.value.url, (url) => {
  const corrected = removeDoubledScheme(url || '')
  if (corrected !== (url || '').trim()) form.value.url = corrected
  else autoFillName()
})

watch([
  () => form.value.config.concurrency,
  () => form.value.config.requestDelay,
  () => form.value.config.downloadSpeedLimit
], () => {
  if (!formInitialized.value) return
  if (!downloadStore.isRunning(props.projectId) && !downloadStore.isPaused(props.projectId)) return

  if (liveSyncTimer) {
    clearTimeout(liveSyncTimer)
  }

  liveSyncTimer = setTimeout(async () => {
    try {
      await downloadStore.setConcurrency(props.projectId, form.value.config.concurrency)
      await downloadStore.setRequestDelay(props.projectId, form.value.config.requestDelay)
      await downloadStore.setDownloadSpeedLimit(props.projectId, form.value.config.downloadSpeedLimit)
    } catch (err: any) {
      saveError.value = err?.message || String(err)
    }
  }, 250)
})

// The project header shows the same save action while there are changes.
defineExpose({ save: saveProject, saving, canSave })
</script>

<style scoped>
.action-bar {
  position: sticky;
  bottom: 0;
  z-index: 2;
  margin-top: 12px;
  padding: 6px 0;
  align-items: center;
  background: rgb(var(--v-theme-surface));
  border-top: 1px solid rgba(var(--v-theme-on-surface), 0.12);
}

.tab-dot {
  width: 7px;
  height: 7px;
  margin-inline-start: 6px;
  border-radius: 50%;
  background: rgb(var(--v-theme-primary));
}

.tabs-highlight :deep(.v-tab) {
  transition: all 0.2s ease;
}
.tabs-highlight :deep(.v-tab--active) {
  background: rgba(33, 150, 243, 0.14);
  border-radius: 6px;
  font-weight: 600;
}

/* Pull the slider value bubble down so its wedge tip meets the thumb */
:deep(.v-slider-thumb__label) {
  bottom: calc(var(--v-slider-thumb-size) / 2 - 4px) !important;
}
</style>
