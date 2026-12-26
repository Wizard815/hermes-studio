import type { Context, Next } from 'koa'
import { defaultPermissions, permissionsForUser } from '../repositories/access-store'
import { canUseProfile, canViewChatId } from '../services/access/chat-access'
import { routeAccess } from '../services/access/policy'

const CHAT_KEYS = ['session_id', 'sessionId', 'parent_session_id', 'parentSessionId', 'session', 'session_ids', 'sessionIds']
const CHAT_ROUTES = [
  /^\/api\/studio\/sessions\/(?:(?:conversations|hermes)\/)?([^/]+)/i,
  /^\/api\/studio\/(?:run-limits|chat-tools|chat-notes|chat-prs|tool-load)\/chats\/([^/]+)/i,
  /^\/api\/coding-agents\/(?:runs|cleanroom\/sessions)\/([^/]+)/i,
]

const strings = (value: unknown): string[] => (Array.isArray(value) ? value : [value])
  .map(item => (item && typeof item === 'object' ? (item as { id?: unknown }).id : item))
  .filter((item): item is string => typeof item === 'string' && !!item.trim()).map(item => item.trim())

function namedChats(ctx: Context): string[] {
  const body = ctx.request.body && typeof ctx.request.body === 'object' ? ctx.request.body as Record<string, unknown> : {}
  const inPath = CHAT_ROUTES.map(route => route.exec(ctx.path)?.[1]).filter((id): id is string => !!id)
    .map(id => { try { return decodeURIComponent(id) } catch { return id } })
  const fields = CHAT_KEYS.flatMap(key => [...strings(ctx.query[key]), ...strings(body[key])])
  return [...new Set([...inPath, ...fields])]
}

/** Every profile the request names, wherever it names it: a check of only one place could be stepped around. */
function namedProfiles(ctx: Context): string[] {
  const body = ctx.request.body && typeof ctx.request.body === 'object' ? ctx.request.body as Record<string, unknown> : {}
  const inPath = /^\/api\/(?:hermes\/profiles|studio\/voice\/proxy)\/([^/]+)/i.exec(ctx.path)?.[1]
  let named = ''
  try { named = inPath ? decodeURIComponent(inPath) : '' } catch { named = inPath || '' }
  if (named.toLowerCase() === 'runtime-statuses') named = ''
  return [...new Set([...strings(ctx.get('x-hermes-profile')), ...strings(ctx.query.profile), ...strings(body.profile), ...strings(named)])]
}

function refuse(ctx: Context, error: string, permission?: string) {
  ctx.status = 403
  ctx.body = { error, code: 'PERMISSION_REQUIRED', ...(permission ? { permission } : {}) }
}

/**
 * The wall for limited accounts (docs/accounts.md): runs after login, before every route. Unlisted
 * routes are refused, listed ones need their permission, and any profile or chat named in the
 * request must be the account's own. Super administrators and share links (their own rules) pass.
 */
export async function enforceAccess(ctx: Context, next: Next): Promise<void> {
  const user = ctx.state.user
  if (!user || user.role === 'super_admin' || ctx.state.sessionShare || ctx.state.modelGateway) return next()
  const path = ctx.path.toLowerCase()
  if (!path.startsWith('/api') && !path.startsWith('/v1')) return next()

  // A run token held to one shared profile gets what everyone gets, whoever started the run.
  const permissions = user.onlyProfile ? new Set(defaultPermissions()) : permissionsForUser(user.id)
  const access = ctx.state.modelApiKey ? 'settings.api_keys' : routeAccess(ctx.method, ctx.path)
  if (access === 'admin') return refuse(ctx, 'Super administrator privileges are required')
  if (access !== 'open' && !permissions.has(access)) {
    return refuse(ctx, 'Your account is not allowed to do this. Ask an administrator for the permission.', access)
  }
  ctx.state.permissions = permissions
  if (ctx.state.personSession || ctx.state.modelApiKey) return next()

  const foreign = namedProfiles(ctx).find(profile => !canUseProfile(user, profile))
  if (foreign) return refuse(ctx, `Profile "${foreign}" is not available for this user`)
  if (namedChats(ctx).some(id => !canViewChatId(user, id))) {
    ctx.status = 404
    ctx.body = { error: 'Session not found' }
    return
  }
  await next()
}
