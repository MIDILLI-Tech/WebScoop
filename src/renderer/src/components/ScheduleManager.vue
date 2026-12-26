<template>
  <v-card flat>
    <v-row>
      <v-col cols="12">
        <v-switch
          v-model="model.enabled"
          :label="t('schedule.enable')"
          color="primary"
          hide-details
          @update:model-value="onEnabledChange"
        />
      </v-col>

      <template v-if="model.enabled">
        <v-col cols="12">
          <v-select
            v-model="presetCron"
            :label="t('schedule.frequency')"
            :items="cronPresets"
            @update:model-value="applyCronPreset"
          />
        </v-col>

        <v-col cols="12">
          <v-text-field
            v-model="model.cron"
            :label="t('schedule.cronExpression')"
            :hint="t('schedule.cronHint')"
            persistent-hint
            :error-messages="cronError || undefined"
            placeholder="0 */6 * * *"
            prepend-inner-icon="mdi-clock-outline"
          />
        </v-col>

        <v-col cols="12" v-if="nextRunText">
          <v-alert type="info" variant="tonal" density="compact">
            {{ t('schedule.nextRun') }}: {{ nextRunText }}
          </v-alert>
        </v-col>

        <v-col cols="12">
          <v-switch
            v-model="model.incrementalOnly"
            :label="t('schedule.incrementalOnly')"
            :hint="t('schedule.incrementalHint')"
            persistent-hint
            color="primary"
          />
        </v-col>
      </template>
    </v-row>
  </v-card>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { formatDateTime } from '../utils/datetime'

const { t, locale } = useI18n()

interface ScheduleModel {
  enabled: boolean
  cron: string
  incrementalOnly: boolean
}

const model = defineModel<ScheduleModel>({ required: true })

defineProps<{
  projectId: string
}>()

const emit = defineEmits<{
  valid: [value: boolean]
}>()

const presetCron = ref('')

const cronPresets = computed(() => [
  { title: t('schedule.everyHour'), value: '0 * * * *' },
  { title: t('schedule.every6Hours'), value: '0 */6 * * *' },
  { title: t('schedule.daily'), value: '0 2 * * *' },
  { title: t('schedule.weekly'), value: '0 2 * * 1' },
  { title: t('schedule.monthly'), value: '0 2 1 * *' },
  { title: t('schedule.custom'), value: 'custom' }
])

const nextRun = ref<string | null>(null)
const nextRunText = computed(() => formatDateTime(nextRun.value, locale.value))
const cronError = ref('')

function onEnabledChange(enabled: boolean | null): void {
  // Start with a working schedule instead of an empty one that never runs.
  if (enabled && !model.value.cron.trim()) model.value.cron = '0 2 * * *'
}

watch(
  () => [model.value.enabled, model.value.cron] as const,
  async ([enabled, cron]) => {
    const preview = enabled
      ? await window.api.previewSchedule(cron)
      : { valid: true, nextRun: null }
    // Ignore the answer for a value that was changed meanwhile.
    if (enabled !== model.value.enabled || cron !== model.value.cron) return
    nextRun.value = preview.nextRun
    cronError.value = preview.valid ? '' : t('schedule.invalid')
    emit('valid', preview.valid)
  },
  { immediate: true }
)

function applyCronPreset(value: string): void {
  if (value !== 'custom') {
    model.value.cron = value
  }
}

watch(() => model.value.cron, (val) => {
  const match = cronPresets.value.find(p => p.value === val)
  presetCron.value = match ? match.value : 'custom'
}, { immediate: true })
</script>
