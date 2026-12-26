<template>
  <v-layout class="fill-height">
    <!-- Sidebar -->
    <v-navigation-drawer
      v-model="drawer"
      :width="250"
      permanent
      class="border-e"
    >
      <!-- Top: logo and new download, outside the scrolling list -->
      <template #prepend>
        <div class="px-3 pt-3">
          <div class="mb-3 d-flex align-center justify-center" style="cursor: pointer" @click="router.push('/')">
            <AppLogo />
          </div>

          <v-menu location="bottom start" offset="6">
            <template #activator="{ props: menuProps }">
              <v-btn
                color="primary"
                block
                prepend-icon="mdi-plus"
                append-icon="mdi-menu-down"
                v-bind="menuProps"
                class="mb-3"
              >
                {{ t('sidebar.newProject') }}
              </v-btn>
            </template>
            <v-list density="compact" min-width="250">
              <v-list-item prepend-icon="mdi-file-document-outline" @click="createNewProject">
                <v-list-item-title>{{ t('wizard.empty') }}</v-list-item-title>
                <v-list-item-subtitle>{{ t('wizard.emptyHint') }}</v-list-item-subtitle>
              </v-list-item>
              <v-list-item prepend-icon="mdi-auto-fix" @click="wizardOpen = true">
                <v-list-item-title>{{ t('wizard.menu') }}</v-list-item-title>
                <v-list-item-subtitle>{{ t('wizard.menuHint') }}</v-list-item-subtitle>
              </v-list-item>
            </v-list>
          </v-menu>
        </div>
      </template>

      <Sidebar />

      <!-- Bottom: Settings and About links -->
      <template #append>
        <v-divider />
        <v-list density="compact">
          <v-list-item
            prepend-icon="mdi-cog-outline"
            :title="t('settings.title')"
            @click="router.push('/settings')"
            :active="route.path === '/settings'"
          />
          <v-list-item
            prepend-icon="mdi-information-outline"
            :title="t('about.title')"
            @click="router.push('/about')"
            :active="route.path === '/about'"
          />
        </v-list>
      </template>
    </v-navigation-drawer>

    <!-- Main content -->
    <v-main class="fill-height" style="overflow-y: auto">
      <router-view />
    </v-main>
  </v-layout>

  <NewProjectWizard v-model="wizardOpen" />

  <v-snackbar
    :model-value="!!downloadStore.startError"
    color="error"
    timeout="8000"
    @update:model-value="downloadStore.startError = ''"
  >
    {{ downloadStore.startError }}
  </v-snackbar>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useProjectStore } from '../stores/project-store'
import { useDownloadStore } from '../stores/download-store'
import Sidebar from './Sidebar.vue'
import AppLogo from './AppLogo.vue'
import NewProjectWizard from './NewProjectWizard.vue'

const { t } = useI18n()
const router = useRouter()
const downloadStore = useDownloadStore()
const route = useRoute()
const projectStore = useProjectStore()
const drawer = ref(true)
const wizardOpen = ref(false)

async function createNewProject(): Promise<void> {
  try {
    // Reuse an untouched blank project instead of piling up "New Project"
    // rows when the button is clicked repeatedly.
    await projectStore.loadProjects()
    const blank = projectStore.projects.find(
      (p) => p.name === 'New Project' && (p.url === 'https://' || p.url === '') && p.status === 'idle'
    )
    const project = blank ?? (await projectStore.createProject({
      name: 'New Project',
      url: 'https://',
      // Keep empty so DownloadForm can derive baseDir from settings.defaultOutputDir correctly.
      outputDir: ''
    }))
    router.push(`/project/${project.id}`)
  } catch (err) {
    console.error('Failed to create project:', err)
  }
}
</script>
