import { getDb, isSqliteAvailable } from '../../infrastructure/database'
import { SESSIONS_TABLE } from '../../infrastructure/database/schemas'
import { getSession } from '../../public/sessions'

/**
 * Connectors switches (docs/chat-tools.md): the Hermes toolsets and MCP servers
 * one chat has turned off, on top of what its profile has on. Stored as JSON in
 * sessions.chat_tools_off. Every run of the chat sends them to the bridge,
 * which rebuilds the idle chat's tools when they change (from the next message).
 */

export interface ChatToolsOff { toolsets: string[]; mcp: string[] }
export interface ToolsCaller { id?: string | number | null; role?: string | null }
export interface ToolsChat { id: string; user_id?: string | number | null; studio_user_id?: string | number | null; profile?: string | null }

export interface ChatToolsDeps {
  getChat?: (id: string) => ToolsChat | null
  read?: (id: string) => string | null
  write?: (id: string, json: string | null) => void
}

export const NAMES_MAX = 200
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/

function fail(message: string, status: number): never {
  throw Object.assign(new Error(message), { status })
}

function dbRead(id: string): string | null {
  if (!isSqliteAvailable()) return null
  const row = getDb()!.prepare(`SELECT chat_tools_off FROM ${SESSIONS_TABLE} WHERE id = ?`).get(id) as { chat_tools_off?: string | null } | undefined
  return row?.chat_tools_off ?? null
}

function dbWrite(id: string, json: string | null): void {
  if (!isSqliteAvailable()) fail('Studio\'s database is not ready', 503)
  getDb()!.prepare(`UPDATE ${SESSIONS_TABLE} SET chat_tools_off = ? WHERE id = ?`).run(json, id)
}

function names(value: unknown, field: string, strict: boolean): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) {
    if (strict) fail(`${field} must be a list of names`, 400)
    return []
  }
  const out = new Set<string>()
  for (const item of value) {
    const name = typeof item === 'string' ? item.trim() : ''
    if (!NAME.test(name)) {
      if (strict) fail(`${field}: "${String(item).slice(0, 80)}" is not a toolset or server name`, 400)
      continue
    }
    out.add(name)
  }
  if (out.size > NAMES_MAX) fail(`${field}: at most ${NAMES_MAX} names`, 400)
  return [...out].sort()
}

export class ChatTools {
  constructor(private readonly deps: ChatToolsDeps = {}) {}

  /** The chat, if `caller` may see it: theirs, or any for a super admin. A null caller is Studio itself. */
  chat(id: unknown, caller: ToolsCaller | null | undefined): ToolsChat {
    const sid = String(id ?? '').trim()
    if (!sid) fail('Name the chat', 400)
    const row = (this.deps.getChat ?? (value => getSession(value) as ToolsChat | null))(sid)
    if (!row) fail(`No chat ${sid}`, 404)
    if (caller !== null && caller?.role !== 'super_admin') {
      const me = String(caller?.id ?? '')
      const owner = String(row.studio_user_id ?? row.user_id ?? '')
      if (!me || (owner && owner !== me)) fail('That chat is not yours', 403)
    }
    return row
  }

  /** What the chat has off. A broken row reads as nothing off. */
  off(id: string): ChatToolsOff {
    let raw: unknown = null
    try { raw = JSON.parse((this.deps.read ?? dbRead)(id) || 'null') } catch { raw = null }
    const value = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
    return { toolsets: names(value.toolsets, 'toolsets', false), mcp: names(value.mcp, 'mcp', false) }
  }

  get(id: unknown, caller: ToolsCaller | null | undefined): ChatToolsOff & { profile: string } {
    const chat = this.chat(id, caller)
    return { ...this.off(chat.id), profile: String(chat.profile || 'default') }
  }

  set(id: unknown, input: Record<string, unknown>, caller: ToolsCaller | null | undefined): ChatToolsOff {
    const chat = this.chat(id, caller)
    const next = { toolsets: names(input.toolsets, 'toolsets', true), mcp: names(input.mcp, 'mcp', true) }
    const empty = !next.toolsets.length && !next.mcp.length
    ;(this.deps.write ?? dbWrite)(chat.id, empty ? null : JSON.stringify(next))
    return next
  }

  /** The bridge's names: toolsets as they are, MCP servers as `mcp-<server>`. */
  bridgeNames(id: string): string[] {
    const off = this.off(id)
    return [...off.toolsets, ...off.mcp.map(name => `mcp-${name}`)].sort()
  }
}

let shared: ChatTools | null = null
export function chatTools(): ChatTools {
  if (!shared) shared = new ChatTools()
  return shared
}
