/* global window */
import { v as sharedValue } from './index-fixture.js'

const run = () => `${sharedValue}-lazy`

window.__viteFixtureLazyRan = true

export { run as default }
