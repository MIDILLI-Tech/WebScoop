<template>
  <div class="app-logo" :style="{ '--logo-height': `${height}px` }">
    <img
      :src="logoUrl"
      alt=""
      class="app-logo__mark"
      :class="{ 'app-logo__mark--dark': theme.current.value.dark }"
    />
    <span class="app-logo__text">Web<span class="app-logo__scoop">Scoop</span></span>
  </div>
</template>

<script setup lang="ts">
import { useTheme } from 'vuetify'
import logoUrl from '../assets/webscoop-no-text.png'

withDefaults(defineProps<{ height?: number }>(), { height: 36 })

const theme = useTheme()
</script>

<style scoped>
.app-logo {
  display: inline-flex;
  align-items: center;
  gap: calc(var(--logo-height) * 0.2);
}

.app-logo__mark {
  height: var(--logo-height);
  width: auto;
  display: block;
}

/* Turns the logo's navy strokes light while keeping the blue parts blue. */
.app-logo__mark--dark {
  filter: invert(1) hue-rotate(180deg);
}

.app-logo__text {
  font-size: calc(var(--logo-height) * 0.56);
  font-weight: 800;
  letter-spacing: -0.02em;
  line-height: 1;
  color: rgb(var(--v-theme-on-surface));
}

.app-logo__scoop {
  color: rgb(var(--v-theme-primary));
}
</style>
