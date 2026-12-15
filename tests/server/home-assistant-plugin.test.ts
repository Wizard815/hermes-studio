import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  HOME_ASSISTANT_PLUGIN, homeAssistantPluginSource, installHomeAssistantPluginEverywhere, withHomeAssistantPluginEnabled,
} from '../../packages/server/src/modules/hermes/services/home-assistant-plugin'

function setup(configs: Record<string, Record<string, any> | null>) {
  const root = mkdtempSync(join(tmpdir(), 'ha-plugin-'))
  const stored: Record<string, Record<string, any>> = {}
  for (const [profile, config] of Object.entries(configs)) {
    mkdirSync(join(root, profile), { recursive: true })
    if (config) { stored[profile] = config; writeFileSync(join(root, profile, 'config.yaml'), 'x: 1\n') }
  }
  const deps = {
    source: homeAssistantPluginSource,
    profiles: () => Object.keys(configs),
    profileDir: (profile: string) => join(root, profile),
    updateConfig: (async (profile: string, updater: any) => {
      const out = await updater(structuredClone(stored[profile] || {}))
      if (out.write !== false) stored[profile] = out.data
      return out.result
    }) as any,
  }
  return { root, stored, deps }
}

describe('Home Assistant ask-first is a Hermes plugin Studio installs', () => {
  it('ships the plugin files', () => {
    const source = homeAssistantPluginSource()
    expect(readFileSync(join(source, 'plugin.yaml'), 'utf8')).toContain(`name: ${HOME_ASSISTANT_PLUGIN}`)
    expect(readFileSync(join(source, '__init__.py'), 'utf8')).toContain('def register(ctx)')
  })

  it('adds itself to plugins.enabled and keeps what was there', () => {
    expect(withHomeAssistantPluginEnabled({ plugins: { enabled: ['llm_wiki'] } })).toMatchObject({ changed: true, config: { plugins: { enabled: ['llm_wiki', HOME_ASSISTANT_PLUGIN] } } })
    expect(withHomeAssistantPluginEnabled({ plugins: { enabled: [HOME_ASSISTANT_PLUGIN] } }).changed).toBe(false)
  })

  it('leaves a profile that disabled it alone', () => {
    const config = { plugins: { disabled: [HOME_ASSISTANT_PLUGIN] } }
    expect(withHomeAssistantPluginEnabled(config)).toEqual({ config, enabled: false, changed: false })
  })

  it('copies into every profile with a Hermes config and skips the rest', async () => {
    const { root, stored, deps } = setup({ default: {}, work: { plugins: { disabled: [HOME_ASSISTANT_PLUGIN] } }, fresh: null })
    const result = await installHomeAssistantPluginEverywhere(deps)
    expect(result).toEqual({ enabled: ['default'], skipped: ['work', 'fresh'], failed: [] })
    expect(existsSync(join(root, 'default', 'plugins', HOME_ASSISTANT_PLUGIN, '__init__.py'))).toBe(true)
    expect(stored.default.plugins.enabled).toEqual([HOME_ASSISTANT_PLUGIN])
    expect(existsSync(join(root, 'fresh', 'config.yaml'))).toBe(false)
    expect(existsSync(join(root, 'fresh', 'plugins'))).toBe(false)
  })
})
