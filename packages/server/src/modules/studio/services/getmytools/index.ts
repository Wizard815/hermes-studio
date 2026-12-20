import { readConfigYamlForProfile, updateConfigYamlForProfile } from '../../public/provider-config'

/**
 * getmytools for Hermes chats (docs/getmytools.md): a switch per profile in
 * config.yaml `tools.getmytools`. When it is on, Hermes keeps only its basic
 * tools in the model's list; every MCP server's and plugin's tool sits behind
 * tool search, and a decision model answers each search with the one to three
 * tools that fit (hermes-agent tools/getmytools_pick.py). `/getmytools` in a
 * chat turns it on or off; Settings → Tools has the same switch.
 */
export interface GetMyToolsSettings {
  enabled: boolean
  model: string
  max: number
}

const ON = new Set(['on', 'true', '1', 'yes'])

export function cleanGetMyTools(raw: unknown): GetMyToolsSettings {
  const value = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const max = Number.parseInt(String(value.max ?? 3), 10)
  const model = typeof value.model === 'string' && !/[\r\n]/.test(value.model) ? value.model.trim() : ''
  return {
    enabled: value.enabled === true || ON.has(String(value.enabled ?? 'off').trim().toLowerCase()),
    model,
    max: Number.isFinite(max) ? Math.max(1, Math.min(5, max)) : 3,
  }
}

export async function readGetMyTools(profile: string): Promise<GetMyToolsSettings> {
  const config = await readConfigYamlForProfile(profile)
  return cleanGetMyTools(config?.tools?.getmytools)
}

export async function writeGetMyTools(profile: string, patch: Partial<GetMyToolsSettings>): Promise<GetMyToolsSettings> {
  let saved = cleanGetMyTools({})
  await updateConfigYamlForProfile(profile, config => {
    const tools = config.tools && typeof config.tools === 'object' ? config.tools : {}
    saved = cleanGetMyTools({ ...cleanGetMyTools(tools.getmytools), ...patch })
    // Hermes reads on/off strings (YAML `on` would turn into a boolean in some readers).
    tools.getmytools = { enabled: saved.enabled ? 'on' : 'off', model: saved.model, max: saved.max }
    config.tools = tools
    return config
  })
  return saved
}

export interface GetMyToolsCommandResult {
  ok: boolean
  message: string
  settings?: GetMyToolsSettings
}

const USAGE = 'Use /getmytools (turns it on or off), or /getmytools on, off, status, settings, max 1-5, model NAME (empty = the auxiliary route).'

function describe(profile: string, s: GetMyToolsSettings): string {
  if (!s.enabled) return `getmytools is off for ${profile}: the MCP servers' and plugins' tools follow the normal tool search setting.`
  return `getmytools is on for ${profile}: only the basic tools stay in the model's list. The rest sit behind tool search, and a decision model (${s.model || 'the auxiliary getmytools route, the main model by default'}) hands up to ${s.max} per ask. It applies from this chat's next message.`
}

/** `/getmytools [on|off|status|max N|model NAME]` in a Hermes chat. Changes need a super admin (the profile is shared). */
export async function getMyToolsCommand(profile: string, args: string, canEdit: boolean): Promise<GetMyToolsCommandResult> {
  const [word = '', ...rest] = args.trim().split(/\s+/).filter(Boolean)
  const verb = word.toLowerCase()
  const current = await readGetMyTools(profile)
  if (verb === 'status') return { ok: true, message: describe(profile, current), settings: current }
  if (verb === 'settings' || verb === 'setup') {
    return { ok: true, message: `getmytools settings for ${profile} are in Settings → Tools.`, settings: current }
  }
  let patch: Partial<GetMyToolsSettings> | null = null
  if (verb === '' || verb === 'toggle') patch = { enabled: !current.enabled }
  else if (verb === 'on' || verb === 'off') patch = { enabled: verb === 'on' }
  else if (verb === 'max') {
    const n = Number.parseInt(rest[0] || '', 10)
    if (!(n >= 1 && n <= 5)) return { ok: false, message: 'Use /getmytools max 1 to 5.' }
    patch = { max: n }
  } else if (verb === 'model') patch = { model: rest.join(' ') }
  if (!patch) return { ok: false, message: USAGE }
  if (!canEdit) return { ok: false, message: `Only a super admin can change getmytools (it is set for the whole ${profile} profile). ${describe(profile, current)}` }
  const saved = await writeGetMyTools(profile, patch)
  return { ok: true, message: describe(profile, saved), settings: saved }
}
