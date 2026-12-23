/* global window, document */
const cycleValue = 'vite-cycle-ok'
const heroUrl = new URL('/assets/hero.svg', import.meta.url).href
const resolvedCssUrl = import.meta.resolve('/assets/lazy.css')

window.__viteFixtureEntryRan = true
window.__viteFixtureEntryUrl = import.meta.url
window.__viteFixtureHeroUrl = heroUrl
window.__viteFixtureResolvedCssUrl = resolvedCssUrl
document.getElementById('hero').src = heroUrl

import(`./LazyPanel-fixture.js`).then((lazy) => {
  const lazyResult = lazy.default()
  window.__viteFixtureLazyResult = lazyResult
  document.getElementById('out').textContent = `${cycleValue}|${lazyResult}`
})

export { cycleValue as v }
