/* global window, document */
import { label, assetUrl, moduleUrl } from './dep.js?v=1'

window.__chunkEntryRan = true
window.__chunkAssetUrl = assetUrl
window.__chunkDepModuleUrl = moduleUrl
window.__chunkEntryModuleUrl = import.meta.url
document.getElementById('out').textContent = label
document.getElementById('pixel').src = assetUrl

const lazy = await import('./lazy.js')
document.getElementById('out').textContent = `${label}|${lazy.value}`
window.__chunkLazyValue = lazy.value
