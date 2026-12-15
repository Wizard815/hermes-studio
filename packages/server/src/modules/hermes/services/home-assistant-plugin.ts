import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { updateConfigYamlForProfile } from './profiles/config'
import { getProfileDir, listProfileNamesFromDisk } from './profiles/profile'

/**
 * Home Assistant actions ask first (docs/home-assistant-approvals.md). This used to be a hook the
 * Studio bridge pushed into Hermes's plugin manager, so it only held in Studio's own chats. It is
 * a real Hermes plugin now (assets/hermes-plugins/studio_home_assistant): Studio copies it into
 * every profile and puts it in `plugins.enabled` at startup, so the Hermes CLI and Hermes's
 * gateways (Mattermost) ask too. A profile that lists it in `plugins.disabled` is left alone.
 */
export const HOME_ASSISTANT_PLUGIN = 'studio_home_assistant'

/** Studio's copy: dist/server/assets after a build, the source tree in development. */
export function homeAssistantPluginSource(): string {
  const candidates = [
    join(__dirname, 'assets', 'hermes-plugins', HOME_ASSISTANT_PLUGIN),
    resolve(__dirname, '..', '..', '..', 'assets', 'hermes-plugins', HOME_ASSISTANT_PLUGIN),
    join(process.cwd(), 'dist', 'server', 'assets', 'hermes-plugins', HOME_ASSISTANT_PLUGIN),
    join(process.cwd(), 'packages', 'server', 'src', 'assets', 'hermes-plugins', HOME_ASSISTANT_PLUGIN),
  ]
  return candidates.find(dir => existsSync(join(dir, '__init__.py'))) || candidates[candidates.length - 1]
}

const names = (value: unknown): string[] => Array.isArray(value) ? value.map(String) : []

/** The config with the plugin in `plugins.enabled`; unchanged when the user disabled it. */
export function withHomeAssistantPluginEnabled(config: Record<string, any>): { config: Record<string, any>; enabled: boolean; changed: boolean } {
  const plugins = config.plugins && typeof config.plugins === 'object' && !Array.isArray(config.plugins) ? config.plugins : {}
  if (names(plugins.disabled).includes(HOME_ASSISTANT_PLUGIN)) return { config, enabled: false, changed: false }
  const enabled = names(plugins.enabled)
  if (enabled.includes(HOME_ASSISTANT_PLUGIN)) return { config, enabled: true, changed: false }
  return { config: { ...config, plugins: { ...plugins, enabled: [...enabled, HOME_ASSISTANT_PLUGIN] } }, enabled: true, changed: true }
}

export interface HomeAssistantPluginDeps {
  source: () => string
  profiles: () => string[]
  profileDir: (profile: string) => string
  updateConfig: typeof updateConfigYamlForProfile
}

const defaultDeps: HomeAssistantPluginDeps = {
  source: homeAssistantPluginSource,
  profiles: listProfileNamesFromDisk,
  profileDir: getProfileDir,
  updateConfig: updateConfigYamlForProfile,
}

function copyWhenChanged(source: string, target: string): void {
  mkdirSync(target, { recursive: true })
  for (const name of readdirSync(source)) {
    if (name === '__pycache__') continue
    const from = join(source, name), to = join(target, name)
    let same = false
    try { same = readFileSync(from).equals(readFileSync(to)) } catch { /* new */ }
    if (!same) cpSync(from, to, { recursive: true })
  }
}

/** Copy and enable the plugin in one profile. False when the profile disabled it or has no Hermes config yet. */
export async function installHomeAssistantPlugin(profile: string, deps: HomeAssistantPluginDeps = defaultDeps): Promise<boolean> {
  const home = deps.profileDir(profile || 'default')
  // No config.yaml: Hermes never ran here; don't make one just for this.
  if (!existsSync(join(home, 'config.yaml'))) return false
  const source = deps.source()
  if (!existsSync(join(source, '__init__.py'))) throw new Error("Studio's copy of the Home Assistant ask-first plugin is missing. Rebuild Studio.")
  copyWhenChanged(source, join(home, 'plugins', HOME_ASSISTANT_PLUGIN))
  const enabled = await deps.updateConfig<boolean>(profile || 'default', current => {
    const next = withHomeAssistantPluginEnabled(current && typeof current === 'object' ? current : {})
    return { data: next.config, result: next.enabled, write: next.changed }
  })
  return enabled === true
}

/** Every profile on disk; one profile failing does not stop the rest. */
export async function installHomeAssistantPluginEverywhere(deps: HomeAssistantPluginDeps = defaultDeps): Promise<{ enabled: string[]; skipped: string[]; failed: string[] }> {
  const result = { enabled: [] as string[], skipped: [] as string[], failed: [] as string[] }
  for (const profile of deps.profiles()) {
    try { (await installHomeAssistantPlugin(profile, deps) ? result.enabled : result.skipped).push(profile) }
    catch { result.failed.push(profile) }
  }
  return result
}
