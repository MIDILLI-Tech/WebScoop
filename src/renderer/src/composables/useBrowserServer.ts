import { reactive } from 'vue'

// Shared across components so the open/stop state stays in sync between
// the project header and the progress tab.
const state = reactive<Record<string, boolean>>({})

export function useBrowserServer() {
  function isRunning(projectId: string): boolean {
    return state[projectId] ?? false
  }

  async function check(projectId: string): Promise<void> {
    try {
      state[projectId] = await window.api.isBrowserServerRunning(projectId)
    } catch {
      state[projectId] = false
    }
  }

  async function open(projectId: string): Promise<void> {
    await window.api.openProjectInBrowser(projectId)
    state[projectId] = true
  }

  async function stop(projectId: string): Promise<void> {
    await window.api.closeProjectBrowser(projectId)
    state[projectId] = false
  }

  return { isRunning, check, open, stop }
}