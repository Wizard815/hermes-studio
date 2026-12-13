import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { SandboxError } from './service'

/**
 * Agents work in a sandbox (docs/sandbox.md#agents-work-in-a-sandbox): per Hermes profile, Studio
 * installs the `studio_sandbox` terminal backend (assets/hermes-plugins/studio_sandbox) and sets
 * `terminal.backend: studio_sandbox`, so every command the profile's model runs (terminal,
 * execute_code, file tools) runs in a throwaway Studio sandbox, never on this machine. The backend
 * it replaces is kept in `terminal.studio_sandbox.previous_backend` and put back when it is
 * turned off.
 */
export const AGENT_SANDBOX_BACKEND = 'studio_sandbox'
const DISTROS = new Set(['ubuntu', 'debian', 'fedora', 'rocky', 'alpine', 'arch', 'opensuse', 'node', 'python', 'go'])

export interface AgentSandboxSettings {
  where: string
  kind: 'container' | 'vm'
  distro: string
  network: 'internet' | 'none'
  /** Days a chat's sandbox is kept after its last command (paused while idle), then removed with /work saved. */
  keepDays: number
}

export interface AgentSandboxStatus extends AgentSandboxSettings {
  profile: string
  enabled: boolean
  /** terminal.backend now. */
  backend: string
  previousBackend: string
  installed: boolean
}

export interface AgentSandboxDeps {
  profiles: () => string[]
  profileDir: (profile: string) => string
  readConfig: (profile: string) => Promise<Record<string, any>>
  updateConfig: <T = void>(profile: string, updater: (config: Record<string, any>) => any) => Promise<T | undefined>
  pluginSource: () => string
  /** Studio's address as Hermes on this machine reaches it. */
  studioUrl: () => string
  /** Studio's home folder, where the backend finds the profile's run token (Hermes gateways don't get HERMES_WEB_UI_HOME). */
  webUiHome?: () => string
}

const asObject = (value: unknown): Record<string, any> => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {})

export function cleanAgentSettings(raw: unknown, base?: Partial<AgentSandboxSettings>): AgentSandboxSettings {
  const value = asObject(raw)
  const pick = <K extends keyof AgentSandboxSettings>(key: K) => (value[key] !== undefined ? value[key] : base?.[key])
  const distro = String(pick('distro') || 'ubuntu').toLowerCase()
  return {
    where: String(pick('where') || 'here').trim().slice(0, 120) || 'here',
    kind: pick('kind') === 'vm' ? 'vm' : 'container',
    distro: DISTROS.has(distro) ? distro : 'ubuntu',
    // Moving a profile to Workshop turns its network off; it can be turned on again after.
    network: (value.network === undefined && value.where !== undefined && String(value.where).toLowerCase() === 'workshop' ? 'none' : pick('network')) === 'none' ? 'none' : 'internet',
    keepDays: Math.min(30, Math.max(1, Math.round(Number(pick('keepDays') ?? value.keep_days) || 7))),
  }
}

export class AgentSandboxService {
  constructor(private readonly deps: AgentSandboxDeps) {}

  private profileName(value: unknown): string {
    const name = String(value || '').trim()
    if (!name || !this.deps.profiles().includes(name)) throw new SandboxError(`There is no Hermes profile called "${name}".`, 404)
    return name
  }

  private pluginDir(profile: string) { return join(this.deps.profileDir(profile), 'plugins', AGENT_SANDBOX_BACKEND) }

  installPlugin(profile: string): string {
    const source = this.deps.pluginSource()
    if (!existsSync(join(source, '__init__.py'))) throw new SandboxError("Studio's copy of the sandbox backend is missing. Reinstall or rebuild Studio.", 500)
    const target = this.pluginDir(profile)
    rmSync(target, { recursive: true, force: true })
    mkdirSync(target, { recursive: true })
    for (const name of readdirSync(source)) if (name !== '__pycache__') cpSync(join(source, name), join(target, name), { recursive: true })
    return target
  }

  async profileStatus(profile: string): Promise<AgentSandboxStatus> {
    const config = asObject(await this.deps.readConfig(profile).catch(() => ({})))
    const terminal = asObject(config.terminal)
    const block = asObject(terminal[AGENT_SANDBOX_BACKEND])
    const backend = String(terminal.backend || 'local')
    return {
      profile,
      ...cleanAgentSettings(block),
      enabled: backend === AGENT_SANDBOX_BACKEND,
      backend,
      previousBackend: String(block.previous_backend || ''),
      installed: existsSync(join(this.pluginDir(profile), '__init__.py')),
    }
  }

  async status(): Promise<AgentSandboxStatus[]> {
    return Promise.all(this.deps.profiles().map(name => this.profileStatus(name)))
  }

  /** Turn it on or off for one profile (`profile`), or every profile (`profile: "*"`), and save its settings. */
  async save(profileInput: unknown, input: Record<string, unknown>): Promise<AgentSandboxStatus[]> {
    const names = profileInput === '*' ? this.deps.profiles() : [this.profileName(profileInput)]
    const out: AgentSandboxStatus[] = []
    for (const profile of names) out.push(await this.saveOne(profile, input))
    return out
  }

  private async saveOne(profile: string, input: Record<string, unknown>): Promise<AgentSandboxStatus> {
    const enable = typeof input.enabled === 'boolean' ? input.enabled : undefined
    if (enable) this.installPlugin(profile)
    await this.deps.updateConfig(profile, (config: Record<string, any>) => {
      const data = asObject(config)
      const terminal = { ...asObject(data.terminal) }
      const before = asObject(terminal[AGENT_SANDBOX_BACKEND])
      const settings = cleanAgentSettings(input, cleanAgentSettings(before))
      const block: Record<string, any> = { ...before, ...settings, url: this.deps.studioUrl(), profile, ...(this.deps.webUiHome ? { web_ui_home: this.deps.webUiHome() } : {}) }
      const plugins = { ...asObject(data.plugins) }
      const enabled = new Set<string>(Array.isArray(plugins.enabled) ? plugins.enabled.map(String) : [])
      const current = String(terminal.backend || 'local')
      if (enable === true && current !== AGENT_SANDBOX_BACKEND) {
        block.previous_backend = current
        terminal.backend = AGENT_SANDBOX_BACKEND
      } else if (enable === false && current === AGENT_SANDBOX_BACKEND) {
        terminal.backend = String(block.previous_backend || 'local')
        delete block.previous_backend
      }
      if (enable === true) {
        enabled.add(AGENT_SANDBOX_BACKEND)
        if (Array.isArray(plugins.disabled)) plugins.disabled = plugins.disabled.filter((name: unknown) => name !== AGENT_SANDBOX_BACKEND)
      }
      if (enable === false) enabled.delete(AGENT_SANDBOX_BACKEND)
      plugins.enabled = [...enabled]
      terminal[AGENT_SANDBOX_BACKEND] = block
      return { data: { ...data, terminal, plugins }, result: undefined, write: true }
    })
    return this.profileStatus(profile)
  }
}
