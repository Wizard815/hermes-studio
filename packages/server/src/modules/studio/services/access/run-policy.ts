import { permissionsForUser } from '../../repositories/access-store'
import { getSession, updateSession } from '../../repositories/session-store'
import { findUserById } from '../../repositories/users-store'
import { getAgentSandboxes } from '../sandbox/routed'
import { canUseProfile, canViewChat } from './chat-access'

export type RunAgentKind = 'hermes' | 'ekko' | 'coding'

/** The parts of a run request a limited account can't choose for itself. */
interface RunRequest {
  session_id?: string
  workspace?: string | null
  permission_mode?: string
  mcpServers?: unknown
  mcp_servers?: unknown
  baseUrl?: unknown
  base_url?: unknown
  apiKey?: unknown
  api_key?: unknown
}

export class RunNotAllowedError extends Error {
  readonly status = 403
  constructor(message: string, readonly permission?: string) { super(message) }
}

const sandboxOn = (profile: string) => getAgentSandboxes().profileStatus(profile).then(status => status.enabled && status.installed, () => false)

/**
 * The last check before an agent starts (docs/accounts.md), whatever started it: a chat, a queued
 * message, a workflow, a group chat. Both the account that asked and the chat's owner count, so a
 * limited account's chat keeps its limits whoever's connection it runs on. Changes `data` in place.
 */
export async function enforceRunAccess(
  userId: number | string | null | undefined,
  data: RunRequest,
  profile: string,
  kind: RunAgentKind,
  profileSandboxed: (profile: string) => Promise<boolean> = sandboxOn,
): Promise<void> {
  const session = data.session_id ? getSession(data.session_id) : null
  const ids = new Set([userId, session?.studio_user_id].map(Number).filter(id => Number.isSafeInteger(id) && id > 0))
  for (const id of ids) {
    const user = findUserById(id)
    if (!user || user.status !== 'active') {
      // An administrator may go on with the chat of an account that is gone.
      if (Number(userId) !== id && ids.has(Number(userId))) continue
      throw new RunNotAllowedError('This account is disabled or no longer exists.')
    }
    if (user.role === 'super_admin') continue
    if (!canUseProfile(user, profile)) throw new RunNotAllowedError(`Profile "${profile}" is not available for this user`)
    if (Number(userId) === id && session && !['group_chat', 'workflow'].includes(session.source) && !canViewChat(user, session)) throw new RunNotAllowedError('Session not found')
    const allowed = permissionsForUser(id)
    if (kind === 'coding' && !allowed.has('agents.coding')) {
      throw new RunNotAllowedError('Your account cannot use coding agents. Ask an administrator for "Coding agents", or start a Hermes chat.', 'agents.coding')
    }
    if (kind === 'ekko' && !allowed.has('agents.ekko')) {
      throw new RunNotAllowedError('Your account cannot use the Ekko agent. Ask an administrator for "Ekko agent", or start a Hermes chat.', 'agents.ekko')
    }
    if (kind === 'hermes' && !allowed.has('agents.unsandboxed') && !await profileSandboxed(profile)) {
      throw new RunNotAllowedError(`Your account only runs agents in a sandbox, and profile "${profile}" has none. An administrator can turn it on under Settings → Account Management.`, 'agents.unsandboxed')
    }
    // An MCP server sent with the message would start a program on this machine.
    delete data.mcpServers
    delete data.mcp_servers
    if (!allowed.has('workspace.models')) for (const key of ['baseUrl', 'base_url', 'apiKey', 'api_key'] as const) delete data[key]
    if (!allowed.has('workspace.files') && data.workspace && data.workspace !== session?.workspace) delete data.workspace
    if (!allowed.has('chat.full_access')) {
      if (data.permission_mode === 'full_access') data.permission_mode = 'ask'
      if (session?.permission_mode === 'full_access') updateSession(session.id, { permission_mode: 'ask' })
    }
  }
}
