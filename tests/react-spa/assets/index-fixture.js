/* global window, document */
const cycleValue = 'vite-cycle-ok'
const heroUrl = new URL('/assets/hero.svg', import.meta.url).href
const resolvedCssUrl = import.meta.resolve('/assets/lazy.css')

window.__viteFixtureEntryRan = true
window.__viteFixtureEntryUrl = import.meta.url
window.__viteFixtureHeroUrl = heroUrl
window.__viteFixtureResolvedCssUrl = resolvedCssUrl
document.getElementById('hero').src = heroUrl

// Vite's runtime preload helper inserts a modulepreload link for lazy JS
// chunks. Offline chunks are inlined, so the saved page must suppress it.
const preloadLink = document.createElement('link')
preloadLink.rel = 'modulepreload'
preloadLink.crossOrigin = ''
preloadLink.as = 'script'
preloadLink.href = new URL('./LazyPanel-fixture.js', import.meta.url).href
document.head.appendChild(preloadLink)
window.__viteFixturePreloadConnected = preloadLink.isConnected

// Stylesheet links must still be allowed through the preload guard.
const runtimeStyle = document.createElement('link')
runtimeStyle.rel = 'stylesheet'
runtimeStyle.href = resolvedCssUrl
document.head.appendChild(runtimeStyle)
window.__viteFixtureRuntimeStyleConnected = runtimeStyle.isConnected

import(`./LazyPanel-fixture.js`).then((lazy) => {
  const lazyResult = lazy.default()
  window.__viteFixtureLazyResult = lazyResult
  document.getElementById('out').textContent = `${cycleValue}|${lazyResult}`
})

export { cycleValue as v }
