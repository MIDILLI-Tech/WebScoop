<template>
  <v-container v-if="project" class="py-2 px-4" fluid>
    <!-- Header -->
    <div class="d-flex align-center mb-3">
      <v-btn icon="mdi-arrow-left" variant="text" size="small" @click="$router.push('/')" />
      <div class="ml-1">
        <h2 class="text-subtitle-1 font-weight-bold">{{ project.name }}</h2>
        <span class="text-caption text-medium-emphasis">{{ project.url }}</span>
      </div>
      <v-spacer />
      <v-chip :color="statusColor" variant="elevated" class="mr-2">
        <v-icon start :icon="statusIcon" /> {{ statusLabel }}
      </v-chip>
      <v-btn
        v-if="hasUnsavedConfig"
        height="26"
        variant="outlined"
        color="primary"
        prepend-icon="mdi-content-save-outline"
        class="mr-2"
        :loading="configForm?.saving"
        :disabled="!configForm?.canSave"
        @click="configForm?.save()"
      >
        {{ t('form.saveSettings') }}
      </v-btn>
      <v-btn
        v-if="!downloadStore.isRunning(projectId) && !downloadStore.isPaused(projectId)"
        color="primary"
        height="26"
        prepend-icon="mdi-download"
        :disabled="configForm?.canSave === false"
        @click="startCrawl"
      >
        {{ t('project.start') }}
      </v-btn>
      <v-btn
        v-if="downloadStore.isRunning(projectId)"
        color="warning"
        height="26"
        prepend-icon="mdi-pause"
        variant="outlined"
        @click="pauseCrawl"
      >
        {{ t('project.pause') }}
      </v-btn>
      <v-btn
        v-if="downloadStore.isPaused(projectId)"
        color="success"
        height="26"
        prepend-icon="mdi-play"
        @click="resumeCrawl"
      >
        {{ t('project.resume') }}
      </v-btn>
      <v-menu>
        <template #activator="{ props: menuProps }">
          <v-btn icon="mdi-dots-vertical" variant="text" v-bind="menuProps" class="ml-1" />
        </template>
        <v-list density="compact">
          <v-list-item prepend-icon="mdi-folder-open" @click="openOutputDir">
            {{ t('project.openFolder') }}
          </v-list-item>
          <v-list-item v-if="indexFilePath" prepend-icon="mdi-open-in-new" @click="openIndexInBrowser">
            {{ t('project.openInBrowser') }}
          </v-list-item>
          <v-list-item v-if="browserServerRunning" prepend-icon="mdi-stop-circle-outline" @click="stopBrowserServer">
            {{ t('project.stopServer') }}
          </v-list-item>
          <v-list-item prepend-icon="mdi-content-copy" @click="duplicateProject">
            {{ t('project.duplicate') }}
          </v-list-item>
          <v-divider />
          <v-list-item prepend-icon="mdi-delete" base-color="error" @click="confirmDelete = true">
            {{ t('project.delete') }}
          </v-list-item>
        </v-list>
      </v-menu>
    </div>

    <!-- The site answers only without encryption: the user decides -->
    <v-alert v-if="httpFallback" type="warning" variant="tonal" density="compact" class="mb-3">
      <div class="text-body-2 text-high-emphasis">{{ t('project.httpOnly') }}</div>
      <v-btn
        size="small"
        variant="flat"
        color="warning"
        class="mt-2"
        prepend-icon="mdi-lock-open-alert-outline"
        :title="httpFallback.to"
        @click="downloadOverHttp"
      >
        {{ t('project.httpDownload') }}
      </v-btn>
    </v-alert>

    <!-- Tabs -->
    <v-tabs v-model="activeTab" color="primary" density="compact" class="mb-3">
      <v-tab value="config" prepend-icon="mdi-cog">
        {{ t('project.config') }}
        <span v-if="hasUnsavedConfig" class="ml-1 text-warning">*</span>
      </v-tab>
      <v-tab value="progress" prepend-icon="mdi-chart-line">
        {{ t('project.statusTab') }}
        <v-badge
          v-if="downloadStore.isRunning(projectId)"
          :content="overallPercent + '%'"
          color="primary"
          inline
          class="ml-1"
        />
      </v-tab>
      <v-tab value="files" prepend-icon="mdi-file-tree">
        {{ t('project.files') }}
        <v-badge
          v-if="stats.downloaded > 0"
          :content="stats.downloaded"
          color="info"
          inline
          class="ml-1"
        />
      </v-tab>
      <v-tab value="log" prepend-icon="mdi-text-box">
        {{ t('project.log') }}
        <v-badge
          v-if="errorCount > 0"
          :content="errorCount"
          color="error"
          inline
          class="ml-1"
        />
      </v-tab>
    </v-tabs>

    <v-window v-model="activeTab">
      <v-window-item value="config">
        <DownloadForm
          ref="configForm"
          :key="`${projectId}-${formVersion}`"
          :project-id="projectId"
          @started="onFormStarted"
          @saved="onFormSaved"
          @unsaved-changed="onFormUnsavedChanged"
        />
      </v-window-item>
      <v-window-item value="progress">
        <ProgressView :project-id="projectId" />
      </v-window-item>
      <v-window-item value="files">
        <FileTree
          :project-id="projectId"
          :output-dir="project.outputDir || ''"
          :active="activeTab === 'files'"
        />
      </v-window-item>
      <v-window-item value="log">
        <LogViewer :project-id="projectId" />
      </v-window-item>
    </v-window>

    <!-- Delete confirm dialog -->
    <v-dialog v-model="confirmDelete" max-width="520">
      <v-card class="overflow-hidden">
        <div class="d-flex align-center justify-space-between px-4 py-2 bg-error text-white">
          <span class="text-subtitle-1 font-weight-bold text-wrap">{{ t('project.deleteConfirm') }}</span>
          <v-btn icon="mdi-close" size="x-small" variant="text" color="white" @click="confirmDelete = false" />
        </div>
        <v-card-text class="pt-3">{{ t('project.deleteHint') }}</v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn @click="confirmDelete = false">{{ t('common.cancel') }}</v-btn>
          <v-btn color="error" @click="deleteProject">{{ t('project.delete') }}</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- Unsaved changes: leave confirm dialog -->
    <v-dialog v-model="confirmLeave" max-width="400" persistent>
      <v-card class="overflow-hidden">
        <div class="d-flex align-center justify-space-between px-4 py-2 bg-warning text-white">
          <span class="text-subtitle-1 font-weight-bold text-wrap">{{ t('project.leaveTitle') }}</span>
          <v-btn icon="mdi-close" size="x-small" variant="text" color="white" @click="confirmLeave = false" />
        </div>
        <v-card-text class="pt-3">{{ t('project.leaveText') }}</v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn @click="confirmLeave = false">{{ t('common.cancel') }}</v-btn>
          <v-btn color="warning" @click="leaveAnyway">{{ t('project.leaveDiscard') }}</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <v-snackbar v-model="showActionError" color="error" timeout="4000">
      {{ actionError }}
    </v-snackbar>

    <!-- Crawl completed -->
    <v-snackbar v-model="showCompleted" color="success" timeout="9000">
      <div class="d-flex flex-column ga-1 py-1">
        <span>{{ t('project.doneMsg') }}</span>
        <div v-if="warcInfo?.path" class="text-caption warc-snackbar-line">
          <div class="d-flex align-center ga-2">
            <v-icon
              :icon="warcInfo.status === 'saved' ? 'mdi-archive-outline' : 'mdi-alert-outline'"
              size="14"
            />
            <span class="font-weight-bold">{{ warcSnackbarLabel }}</span>
            <span v-if="warcInfo.status === 'saved'">
              · {{ warcInfo.responses }} · {{ formatWarcBytes(warcInfo.bytes) }}
            </span>
          </div>
          <div class="mono text-caption warc-snackbar-path" :title="warcInfo.path">
            {{ warcInfo.path }}
          </div>
        </div>
      </div>
      <template #actions>
        <v-btn
          v-if="warcInfo?.path"
          variant="text"
          prepend-icon="mdi-folder-open-outline"
          @click="showWarcFromSnackbar"
        >
          {{ t('warc.showWarcInFolder') }}
        </v-btn>
        <v-btn v-if="indexFilePath" variant="text" @click="openIndexFromSnackbar">
          {{ t('project.openInBrowser') }}
        </v-btn>
        <v-btn variant="text" @click="openFolderFromSnackbar">
          {{ t('project.openFolder') }}
        </v-btn>
      </template>
    </v-snackbar>
  </v-container>

  <!-- Loading / not found -->
  <v-container v-else class="py-8 text-center">
    <v-progress-circular indeterminate color="primary" size="48" />
  </v-container>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { useRoute, useRouter, onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import type { RouteLocationNormalized } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useProjectStore } from '../stores/project-store'
import { useDownloadStore } from '../stores/download-store'
import { useBrowserServer } from '../composables/useBrowserServer'
import DownloadForm from '../components/DownloadForm.vue'
import ProgressView from '../components/ProgressView.vue'
import FileTree from '../components/FileTree.vue'
import LogViewer from '../components/LogViewer.vue'
import { duplicateProjectData } from '../utils/duplicate'
import { formatBytes as formatWarcBytes, revealWarc, warcStatusLabel } from '../utils/warc'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const projectStore = useProjectStore()
const downloadStore = useDownloadStore()

const activeTab = ref('config')
const confirmDelete = ref(false)
const hasUnsavedConfig = ref(false)
/** Raised to load the form again after its project was changed from outside. */
const formVersion = ref(0)
const configForm = ref<InstanceType<typeof DownloadForm> | null>(null)
const browserServer = useBrowserServer()
const browserServerRunning = computed(() => browserServer.isRunning(projectId.value))
const actionError = ref('')
const indexFilePath = ref<string | null>(null)
const warcInfo = computed(() => downloadStore.getWarcInfo(projectId.value))
const showCompleted = ref(false)
const confirmLeave = ref(false)
let pendingLeave: RouteLocationNormalized | null = null
const showActionError = computed({
  get: () => !!actionError.value,
  set: (val: boolean) => {
    if (!val) actionError.value = ''
  }
})

const projectId = computed(() => route.params.id as string)
const project = computed(() => projectStore.projects.find(p => p.id === projectId.value))
const stats = computed(() => downloadStore.getStats(projectId.value))
const errorCount = computed(() => downloadStore.getLogs(projectId.value).filter(l => l.level === 'error').length)

const overallPercent = computed(() => {
  const total = stats.value.downloaded + stats.value.queued
  if (total === 0) return 0
  return Math.round((stats.value.downloaded / total) * 100)
})

const statusColor = computed(() => {
  if (downloadStore.isRunning(projectId.value)) return 'success'
  if (downloadStore.isPaused(projectId.value)) return 'warning'
  if (downloadStore.isStopped(projectId.value)) return 'orange'
  if (project.value?.status === 'paused') return 'warning'
  if (project.value?.status === 'completed') return 'primary'
  if (project.value?.status === 'error') return 'error'
  if (project.value?.status === 'crawling') return 'success'
  return 'grey'
})

const statusIcon = computed(() => {
  if (downloadStore.isRunning(projectId.value)) return 'mdi-download'
  if (downloadStore.isPaused(projectId.value)) return 'mdi-pause-circle'
  if (downloadStore.isStopped(projectId.value)) return 'mdi-stop-circle-outline'
  if (project.value?.status === 'paused') return 'mdi-pause-circle'
  if (project.value?.status === 'completed') return 'mdi-check-circle'
  if (project.value?.status === 'error') return 'mdi-alert-circle'
  return 'mdi-clock-outline'
})

const statusLabel = computed(() => {
  if (downloadStore.isRunning(projectId.value)) return t('progress.downloading')
  if (downloadStore.isPaused(projectId.value)) return t('progress.paused')
  if (downloadStore.isStopped(projectId.value)) return t('progress.stopped')
  if (project.value?.status === 'paused') return t('progress.paused')
  if (project.value?.status === 'completed') return t('progress.done')
  if (project.value?.status === 'error') return t('progress.failed')
  return t('progress.idle')
})

function ensureDefaultTabForProjectStatus(): void {
  if (project.value?.status === 'completed' || downloadStore.isRunning(projectId.value)) {
    activeTab.value = 'progress'
  }
}

async function startCrawl(): Promise<void> {
  try {
    actionError.value = ''

    if (hasUnsavedConfig.value) {
      actionError.value = t('project.unsavedChangesWarning')
      activeTab.value = 'config'
      return
    }

    await downloadStore.startCrawl(projectId.value)
    activeTab.value = 'progress'
  } catch (err: any) {
    actionError.value = err?.message || String(err)
  }
}

const httpFallback = computed(() => {
  const fallback = project.value?.stats?.httpFallback
  if (!fallback || project.value?.status !== 'error' || fallback.from !== project.value.url) return null
  return downloadStore.isRunning(projectId.value) || downloadStore.isPaused(projectId.value) ? null : fallback
})

async function downloadOverHttp(): Promise<void> {
  if (!httpFallback.value) return
  if (!hasUnsavedConfig.value) {
    try {
      await projectStore.updateProject(projectId.value, { url: httpFallback.value.to })
      formVersion.value++
    } catch (err: any) {
      actionError.value = err?.message || String(err)
      return
    }
  }
  await startCrawl()
}

async function pauseCrawl(): Promise<void> {
  try {
    actionError.value = ''
    await downloadStore.pauseCrawl(projectId.value)
  } catch (err: any) {
    actionError.value = err?.message || String(err)
  }
}

async function resumeCrawl(): Promise<void> {
  try {
    actionError.value = ''
    await downloadStore.resumeCrawl(projectId.value)
  } catch (err: any) {
    actionError.value = err?.message || String(err)
  }
}

function onFormUnsavedChanged(value: boolean): void {
  hasUnsavedConfig.value = value
}

async function onFormSaved(): Promise<void> {
  await projectStore.loadProject(projectId.value)
}

async function onFormStarted(): Promise<void> {
  await projectStore.loadProject(projectId.value)
  activeTab.value = 'progress'
}

function openOutputDir(): void {
  if (project.value?.outputDir) {
    window.api.openExternal(project.value.outputDir).catch(downloadStore.reportError)
  }
}

async function refreshIndexFile(): Promise<void> {
  if (!projectId.value) {
    indexFilePath.value = null
    return
  }
  try {
    indexFilePath.value = await window.api.getProjectIndexFile(projectId.value)
  } catch {
    indexFilePath.value = null
  }
}

async function openIndexInBrowser(): Promise<void> {
  if (!projectId.value) return
  if (!indexFilePath.value) {
    await refreshIndexFile()
    if (!indexFilePath.value) return
  }
  try {
    actionError.value = ''
    await browserServer.open(projectId.value)
  } catch (err: any) {
    actionError.value = err?.message || String(err)
  }
}

async function stopBrowserServer(): Promise<void> {
  try {
    actionError.value = ''
    await browserServer.stop(projectId.value)
  } catch (err: any) {
    actionError.value = err?.message || String(err)
  }
}

function openIndexFromSnackbar(): void {
  showCompleted.value = false
  openIndexInBrowser()
}

const warcSnackbarLabel = computed(() => warcStatusLabel(warcInfo.value, t))

async function showWarcFromSnackbar(): Promise<void> {
  try {
    await revealWarc(warcInfo.value?.path)
  } catch (err: any) {
    actionError.value = err?.message || String(err)
  }
}

function openFolderFromSnackbar(): void {
  showCompleted.value = false
  openOutputDir()
}

function leaveAnyway(): void {
  confirmLeave.value = false
  const target = pendingLeave
  pendingLeave = null
  hasUnsavedConfig.value = false
  if (target) router.push(target)
}

function guardUnsaved(to: RouteLocationNormalized): boolean {
  // A deleted project has nothing left to save, and its dialog is gone too.
  if (!hasUnsavedConfig.value || !project.value) return true
  pendingLeave = to
  confirmLeave.value = true
  return false
}

onBeforeRouteLeave(guardUnsaved)
// Switching to another project keeps this view and only changes the route.
onBeforeRouteUpdate(guardUnsaved)

async function duplicateProject(): Promise<void> {
  if (!project.value) return

  try {
    const dup = await projectStore.createProject(
      duplicateProjectData(project.value, projectStore.projects)
    )
    if (dup) router.push(`/project/${dup.id}`)
  } catch (err: any) {
    actionError.value = err?.message || String(err)
  }
}

async function deleteProject(): Promise<void> {
  confirmDelete.value = false
  try {
    await projectStore.deleteProject(projectId.value)
    router.push('/')
  } catch (err: any) {
    actionError.value = err?.message || String(err)
  }
}

onMounted(() => {
  if (projectId.value) {
    projectStore.loadProject(projectId.value).then((loaded) => {
      downloadStore.restoreLastRun(loaded)
      ensureDefaultTabForProjectStatus()
      refreshIndexFile()
    })
    browserServer.check(projectId.value).catch(() => {})
  }
})

watch(projectId, (id) => {
  if (id) {
    projectStore.loadProject(id).then((loaded) => {
      downloadStore.restoreLastRun(loaded)
      ensureDefaultTabForProjectStatus()
      refreshIndexFile()
    })
    browserServer.check(id).catch(() => {})
    activeTab.value = 'config'
    hasUnsavedConfig.value = false
  }
})

watch(() => project.value?.status, () => {
  ensureDefaultTabForProjectStatus()
  refreshIndexFile()
})

// Auto-switch to progress when crawl starts; on end refresh the project row
// and toast a completion snackbar (natural completion only).
watch(() => downloadStore.isRunning(projectId.value), (running, prev) => {
  if (running) {
    activeTab.value = 'progress'
  } else if (prev) {
    projectStore.loadProject(projectId.value).catch(() => {})
    refreshIndexFile()
    if (downloadStore.consumeCompleted(projectId.value)) {
      showCompleted.value = true
    }
  }
})
</script>

<style scoped>
/* Allow delete-confirm title to wrap instead of being clipped */
.v-card-title.text-wrap {
  white-space: normal !important;
  overflow: visible !important;
  text-overflow: unset !important;
}

.warc-snackbar-line {
  opacity: 0.95;
}
.warc-snackbar-path {
  word-break: break-all;
  line-height: 1.25;
  opacity: 0.9;
}
</style>
