import { expect, it } from 'vitest'
import { proxyFromSettings } from '../proxy'

const settings = { proxyHost: 'proxy.test', proxyPort: 8080, proxyUsername: '', proxyPassword: '' }

it('accepts a host that was pasted as an address', () => {
  for (const proxyHost of ['proxy.test', ' http://proxy.test/ ']) {
    expect(proxyFromSettings({ ...settings, proxyHost })).toMatchObject({ host: 'proxy.test', port: 8080 })
  }
})

it('refuses an incomplete proxy instead of downloading without it', () => {
  for (const wrong of [
    { proxyHost: '' }, { proxyHost: 'proxy.test:1' }, { proxyPort: 0 }, { proxyPort: 70_000 },
    { proxyPort: '' as unknown as number }
  ]) {
    expect(proxyFromSettings({ ...settings, ...wrong })).toBeNull()
  }
})
