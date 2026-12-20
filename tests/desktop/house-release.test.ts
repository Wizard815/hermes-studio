import { expect, it } from 'vitest'
import { HOUSE_UPDATE_FEED, isUpstreamReleaseUrl } from '../../packages/desktop/src/main/house-release'
import { resolveDesktopUpdateSource, validateTestUpdateUrl } from '../../packages/desktop/src/main/updater-source'
import { needsHermesInstallStamp } from '../../packages/desktop/scripts/hermes-version.mjs'

it('updates only from the fork releases, never upstream Ekko', () => {
  const source = resolveDesktopUpdateSource({ name: 'hermes-studio' })
  expect(source).toEqual({ channel: 'stable', url: HOUSE_UPDATE_FEED, fallbackUrl: HOUSE_UPDATE_FEED })
  expect(source.url).toBe('https://github.com/Wizard815/hermes-studio/releases/latest/download')
  expect(isUpstreamReleaseUrl(source.url)).toBe(false)
})

it('knows the upstream Ekko addresses', () => {
  expect(isUpstreamReleaseUrl('https://download.ekkolearnai.com/latest')).toBe(true)
  expect(isUpstreamReleaseUrl('https://github.com/EKKOLearnAI/ekko-studio/releases/latest/download')).toBe(true)
  expect(isUpstreamReleaseUrl('https://api.ekkostudio.xyz/api/studio/versions')).toBe(true)
  expect(isUpstreamReleaseUrl('not a url')).toBe(false)
})

it('keeps test feeds off both the fork and upstream production feeds', () => {
  expect(() => validateTestUpdateUrl('https://github.com/Wizard815/hermes-studio/releases/latest/download'))
    .toThrow('production update source')
  expect(() => validateTestUpdateUrl('https://download.ekkolearnai.com/latest')).toThrow('production update source')
  expect(validateTestUpdateUrl('https://updates.example.test/feed')).toBe('https://updates.example.test/feed/')
})

it('stamps the fork main branch with the upstream release it is based on', () => {
  const fork = { version: '0.22.5', ref: 'main', repository: 'https://github.com/Wizard815/hermes-agent.git', commit: 'a'.repeat(40) }
  expect(needsHermesInstallStamp('0.0.0', fork, true)).toBe(true)
  expect(() => needsHermesInstallStamp('0.0.0', fork, false)).toThrow('Hermes version mismatch')
  expect(() => needsHermesInstallStamp('0.0.0', { ...fork, ref: 'some-branch' }, true)).toThrow('Hermes version mismatch')
})
