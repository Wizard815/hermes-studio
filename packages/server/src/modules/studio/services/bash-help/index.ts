import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, join, resolve } from 'node:path'
import { config } from '../../public/config'
import { resolveHomelabSkillsSourceDir } from '../homelab-skills'

/**
 * Shell batching help (docs/bash-help.md). Studio adds a short block to the
 * system prompt of every harness it runs (Hermes, Ekko, Claude Code, Codex, the
 * other coding agents, group chats) that teaches the model to do several
 * lookups in one shell call with the bundled `studio-batch` script, and the
 * mistakes tool-trained models make in a shell. The agent still runs the script
 * through its own shell tool, so its own approvals and sandbox apply.
 *
 * On by default. One Studio-wide default plus an override per Hermes profile,
 * in HERMES_WEB_UI_HOME/bash-help.json. STUDIO_BASH_HELP=0 turns it off
 * everywhere, whatever the file says.
 */
export const BASH_HELP_ENV = 'STUDIO_BASH_HELP'
export const BATCH_SCRIPT_ENV = 'STUDIO_BATCH_SCRIPT'

export interface BashHelpSettings {
  /** The default for every profile without its own setting. */
  enabled: boolean
  /** Per-profile overrides. */
  profiles: Record<string, boolean>
}

export interface BashHelpView extends BashHelpSettings {
  /** False when STUDIO_BASH_HELP turns it off for all of Studio. */
  allowed: boolean
  /** The script. */
  script: string
  /** How the prompt says to run it. */
  command: string
}

const PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

export function bashHelpFile(): string {
  return join(config.appHome, 'bash-help.json')
}

export function bashHelpAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return !/^(0|false|no|off)$/i.test(String(env[BASH_HELP_ENV] || '').trim())
}

/** The bundled script, or STUDIO_BATCH_SCRIPT (for a Studio whose agents see it under another path). */
export function batchScriptPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env[BATCH_SCRIPT_ENV]?.trim()
  if (override) return override
  return join(resolveHomelabSkillsSourceDir(env), 'bash-batch', 'scripts', 'studio-batch')
}

/**
 * How the prompt tells the model to run the script: plain `studio-batch` when that
 * name on PATH is this script (the Docker image links it into /usr/local/bin),
 * else `bash <path>`. A short name matters: models copy it more readily.
 */
export function batchCommand(env: NodeJS.ProcessEnv = process.env): string {
  const script = batchScriptPath(env)
  if (!env[BATCH_SCRIPT_ENV]?.trim()) {
    for (const dir of String(env.PATH || '').split(delimiter)) {
      if (!dir) continue
      const candidate = join(dir, 'studio-batch')
      try {
        if (existsSync(candidate) && realpathSync(candidate) === realpathSync(resolve(script))) return 'studio-batch'
      } catch { /* a dangling link: keep looking */ }
    }
  }
  return `bash ${/^[A-Za-z0-9_./-]+$/.test(script) ? script : `'${script.replace(/'/g, `'\\''`)}'`}`
}

let cache: { mtimeMs: number; path: string; settings: BashHelpSettings } | null = null

function sanitize(raw: any): BashHelpSettings {
  const profiles: Record<string, boolean> = {}
  const input = raw && typeof raw === 'object' && raw.profiles && typeof raw.profiles === 'object' ? raw.profiles : {}
  for (const [name, value] of Object.entries(input)) {
    if (PROFILE_NAME.test(name) && typeof value === 'boolean') profiles[name] = value
  }
  return { enabled: raw?.enabled !== false, profiles }
}

/** Read on every prompt, so it is cached by the file's mtime. */
export function readBashHelpSettings(): BashHelpSettings {
  const path = bashHelpFile()
  let mtimeMs = -1
  try { mtimeMs = statSync(path).mtimeMs } catch { mtimeMs = -1 }
  if (cache && cache.path === path && cache.mtimeMs === mtimeMs) return cache.settings
  let raw: any = {}
  if (mtimeMs >= 0) {
    try { raw = JSON.parse(readFileSync(path, 'utf8')) } catch { raw = {} }
  }
  const settings = sanitize(raw)
  cache = { mtimeMs, path, settings }
  return settings
}

export function bashHelpView(env: NodeJS.ProcessEnv = process.env): BashHelpView {
  return { ...readBashHelpSettings(), allowed: bashHelpAllowed(env), script: batchScriptPath(env), command: batchCommand(env) }
}

/**
 * `{ enabled }` sets the default; `{ profile, enabled }` sets one profile;
 * `{ profile, enabled: null }` makes that profile follow the default again.
 */
export function saveBashHelpSettings(input: unknown): BashHelpSettings {
  const body = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const current = readBashHelpSettings()
  const next: BashHelpSettings = { enabled: current.enabled, profiles: { ...current.profiles } }
  const profile = typeof body.profile === 'string' ? body.profile.trim() : ''
  if (profile) {
    if (!PROFILE_NAME.test(profile)) throw Object.assign(new Error('Unknown profile name'), { status: 400 })
    if (body.enabled === null) delete next.profiles[profile]
    else if (typeof body.enabled === 'boolean') next.profiles[profile] = body.enabled
    else throw Object.assign(new Error('enabled must be true, false or null'), { status: 400 })
  } else if (typeof body.enabled === 'boolean') {
    next.enabled = body.enabled
  } else {
    throw Object.assign(new Error('enabled must be true or false'), { status: 400 })
  }
  const path = bashHelpFile()
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
  renameSync(temp, path)
  cache = null
  return readBashHelpSettings()
}

export function bashHelpEnabledFor(profile?: string | null, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!bashHelpAllowed(env)) return false
  const settings = readBashHelpSettings()
  const name = String(profile || '').trim()
  if (name && Object.prototype.hasOwnProperty.call(settings.profiles, name)) return settings.profiles[name]
  return settings.enabled
}

/** The prompt block. Kept short: it goes into every run's system prompt. */
export function bashHelpText(command: string): string {
  return [
    'Shell batching (Studio): when you need several lookups, get them all in ONE turn instead of one lookup per turn. Before your first lookup, list everything you need to know, then either:',
    '- make several tool calls at once in the same reply (they run together), or',
    `- make one shell call with Studio's batch script:`,
    '',
    `${command} <<'BATCH'`,
    '# where Parse is defined',
    'grep -rn "func Parse" .',
    '# the start of the config',
    'sed -n 1,40p config.yaml',
    'BATCH',
    '',
    'Wait for a result before the next lookup only when the next one depends on it. After you change files, check everything (build, tests, grep for leftovers) in one batch call.',
    'The batch script: one shell command per line; a "# ..." line labels the next command; each result comes back in its own labelled section ending "--- ok" or "--- FAILED"; long output is cut, so keep commands narrow (grep -m, head, sed -n A,Bp); -p after the script name runs read-only lookups at the same time. Your shell tool\'s description may say to prefer file tools over grep, cat or sed: for several lookups at once, this script is the exception.',
    'Rules: only real shell commands go in a batch, never your tool names (read_file, patch, write_file, search_files). No here-documents (<<) inside a batch. Change files with your file tools. If the script is missing, chain the commands with ";" and echo "== label" between them.',
  ].join('\n')
}

/** The block for a profile's runs, or '' when it is off. */
export function bashHelpGuidance(profile?: string | null, env: NodeJS.ProcessEnv = process.env): string {
  if (!bashHelpEnabledFor(profile, env)) return ''
  const script = batchScriptPath(env)
  if (!env[BATCH_SCRIPT_ENV]?.trim() && !existsSync(script)) return ''
  return bashHelpText(batchCommand(env))
}
