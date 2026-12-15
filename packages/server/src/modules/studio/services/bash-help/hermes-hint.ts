import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { getProfileDir, listProfileNames, updateConfigYamlForProfile } from '../../public/profile-config'
import { bashHelpGuidance } from './index'

/**
 * Hermes's terminal tool description ends with a line telling the model to read, search and edit
 * files with the file tools, not the shell. Tool-trained models follow that over the system prompt
 * and never ran studio-batch. Hermes (the Wizard815 fork) has a switch for that line,
 * `terminal.file_tools_hint` in the profile's config.yaml: files (its default), batch or off.
 * Studio sets it to batch where shell batching help is on and back to files where it is off, at
 * startup and whenever the switch changes. A profile set to off by hand is left alone.
 *
 * This replaces the bridge's rewrite of the description (bridge_bash_help.py), which only worked in
 * Studio's own chats and stopped working when Hermes changed the sentence it looked for.
 */
export type TerminalHint = 'files' | 'batch'

/** The config with `terminal.file_tools_hint` set; unchanged when it already says so or says off. */
export function withTerminalHint(config: Record<string, any>, wanted: TerminalHint): { config: Record<string, any>; changed: boolean } {
  const terminal = config.terminal && typeof config.terminal === 'object' && !Array.isArray(config.terminal) ? config.terminal : {}
  const current = String(terminal.file_tools_hint ?? '').trim().toLowerCase()
  if (current === 'off') return { config, changed: false }
  if (current === wanted || (!current && wanted === 'files')) return { config, changed: false }
  return { config: { ...config, terminal: { ...terminal, file_tools_hint: wanted } }, changed: true }
}

export interface TerminalHintDeps {
  profiles: () => string[]
  profileDir: (profile: string) => string
  updateConfig: <T = void>(profile: string, updater: (config: Record<string, any>) => any) => Promise<T | undefined>
  wanted: (profile: string) => TerminalHint
}

const defaultDeps: TerminalHintDeps = {
  profiles: listProfileNames,
  profileDir: getProfileDir,
  updateConfig: updateConfigYamlForProfile,
  wanted: profile => bashHelpGuidance(profile) ? 'batch' : 'files',
}

/** Every profile with a Hermes config.yaml; returns the profiles it changed. */
export async function syncHermesTerminalHint(deps: TerminalHintDeps = defaultDeps): Promise<string[]> {
  const changed: string[] = []
  for (const profile of deps.profiles()) {
    if (!existsSync(join(deps.profileDir(profile), 'config.yaml'))) continue
    const wanted = deps.wanted(profile)
    const wrote = await deps.updateConfig<boolean>(profile, current => {
      const next = withTerminalHint(current && typeof current === 'object' ? current : {}, wanted)
      return { data: next.config, result: next.changed, write: next.changed }
    })
    if (wrote) changed.push(profile)
  }
  return changed
}
