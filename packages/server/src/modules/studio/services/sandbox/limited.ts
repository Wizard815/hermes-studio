import { SandboxError } from './service'
import type { AgentSandboxStatus } from './agents'

/** What Hermes's sandbox backend needs for a chat; nothing that lends Studio's git login or shows other sandboxes. */
const ACTIONS = new Set(['attach', 'create', 'exec', 'write_file', 'read_file', 'pause', 'extend', 'remove'])
const MAX_REMEMBERED = 1000

/** The sandbox's profile, from the name Hermes gives a chat's sandbox: `<profile>:<chat>`. */
const profileOfSession = (session: unknown) => {
  const value = typeof session === 'string' ? session : ''
  const at = value.indexOf(':')
  return at > 0 ? value.slice(0, at) : ''
}
/** Same clean-up as the backend's session_key (assets/hermes-plugins/studio_sandbox). */
const cleanProfile = (profile: string) => profile.replace(/[^\p{L}\p{N}_.:@-]/gu, '_')

/**
 * Sandboxes for the agents of limited accounts (docs/accounts.md): only a profile whose commands
 * run in a sandbox, only that profile's sandboxes, always made with the settings an administrator
 * saved for the profile, whatever the request asks for.
 */
export class LimitedSandboxes {
  private readonly made = new Map<string, string>()

  constructor(private readonly deps: {
    tool: (action: string, input: Record<string, unknown>) => Promise<unknown>
    settings: (profile: string) => Promise<AgentSandboxStatus>
  }) {}

  async tool(profile: string, action: string, input: Record<string, unknown>): Promise<unknown> {
    if (!ACTIONS.has(action)) throw new SandboxError('Your account cannot use this sandbox action', 403)
    if (action === 'attach' || action === 'create') {
      if ((action === 'attach' || input.session) && profileOfSession(input.session) !== cleanProfile(profile)) throw new SandboxError('That chat is not in this profile', 403)
      const reply = await this.deps.tool(action, action === 'attach' ? { session: input.session } : await this.createFields(profile, input)) as any
      if (reply?.sandbox?.id) this.remember(String(reply.sandbox.id), profile)
      return reply
    }
    const id = String(input.sandbox || '')
    if (!id || !await this.owns(profile, id)) throw new SandboxError(`No sandbox ${id || '(none given)'}`, 404)
    const reply = await this.deps.tool(action, input)
    if (action === 'remove') this.made.delete(id)
    return reply
  }

  private async createFields(profile: string, input: Record<string, unknown>) {
    const saved = await this.deps.settings(profile)
    if (!saved.enabled) throw new SandboxError(`Profile "${profile}" does not run its commands in a sandbox`, 403)
    const longest = saved.keepDays * 24 * 60
    return {
      session: input.session,
      purpose: input.purpose,
      minutes: Math.min(longest, Math.max(1, Number(input.minutes) || longest)),
      where: saved.where,
      kind: saved.kind,
      ...(saved.kind === 'container' ? { distro: saved.distro, network: saved.network } : {}),
    }
  }

  private remember(id: string, profile: string) {
    this.made.delete(id)
    this.made.set(id, profile)
    if (this.made.size > MAX_REMEMBERED) this.made.delete(this.made.keys().next().value!)
  }

  private async owns(profile: string, id: string): Promise<boolean> {
    const known = this.made.get(id)
    if (known) return known === profile
    // Studio restarted since it was made: its chat says whose it is.
    const list = await this.deps.tool('list', {}) as { sandboxes?: Array<{ id?: string; session?: string }> }
    const found = list.sandboxes?.find(item => item.id === id)
    if (!found || profileOfSession(found.session) !== cleanProfile(profile)) return false
    this.remember(id, profile)
    return true
  }
}
