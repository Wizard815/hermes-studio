import type { Context } from 'koa'
import { agentKeys, KeyError } from '../services/agent-keys/service'
import { getSession } from '../public/sessions'
import { getChatRunServer } from '../public/chat-run'

/**
 * Agent keys (docs/agent-keys.md). Two sides, kept apart by who calls:
 * - the person (a signed-in browser, app or Studio-cli login token): adds,
 *   fills, changes, removes keys and Yes per chat; `value` hands a key to the
 *   person's own Studio-cli.
 * - agents (run credentials, model-run tokens): list, ask, fetch. They never
 *   get a value, and can't call the person's side even through
 *   ekko_studio_api_request: an agent's token is refused there.
 */

function status(error: unknown): number {
  const value = Number((error as { status?: number })?.status)
  return value >= 400 && value < 600 ? value : 500
}

async function respond(ctx: Context, work: () => unknown) {
  try {
    ctx.body = await work()
  } catch (error) {
    if (!(error instanceof KeyError) && status(error) === 500) throw error
    ctx.status = status(error)
    ctx.body = { error: error instanceof Error ? error.message : String(error), ...(error instanceof KeyError && error.code ? { code: error.code } : {}) }
  }
}

function owner(ctx: Context): string {
  const id = ctx.state.user?.id
  if (id === undefined || id === null || String(id) === '') throw new KeyError('Sign in to Studio first', 401)
  return String(id)
}

/** A person's own login, never an agent's run credential, a share link or the server token. */
function personOnly(ctx: Context): string {
  const state = ctx.state as Record<string, unknown>
  if (state.agentRunCredential || state.runBinding || state.sessionShare || state.serverTokenAuth || !state.interactiveLogin) {
    throw new KeyError('Only you can manage keys, from Studio\'s Keys page or your own Studio-cli. Agents ask with the keys tool.', 403, 'person_only')
  }
  return owner(ctx)
}

const body = (ctx: Context) => (((ctx.request as any).body || {}) as Record<string, any>)

/** The chat an agent's call comes from, if it is the caller's. */
function agentChat(ctx: Context, input: Record<string, any>): string {
  const bound = (ctx.state as any).runBinding?.sessionId
  const sid = String(bound || input.sessionId || input.session_id || '').trim()
  if (!sid) return ''
  const row = getSession(sid) as { user_id?: unknown; studio_user_id?: unknown } | null
  if (!row) throw new KeyError(`No chat ${sid}`, 404)
  const me = owner(ctx)
  const chatOwner = String(row.studio_user_id ?? row.user_id ?? '')
  if (ctx.state.user?.role !== 'super_admin' && chatOwner && chatOwner !== me) throw new KeyError('That chat is not yours', 403)
  return sid
}

// ── The person ─────────────────────────────────────────────────────────

export const list = (ctx: Context) => respond(ctx, () => agentKeys().list(personOnly(ctx)))
export const add = (ctx: Context) => respond(ctx, () => agentKeys().put(personOnly(ctx), body(ctx)))
export const update = (ctx: Context) => respond(ctx, () => agentKeys().update(personOnly(ctx), String(ctx.params.id), body(ctx)))
export const remove = (ctx: Context) => respond(ctx, () => agentKeys().remove(personOnly(ctx), String(ctx.params.id)))
export const fill = (ctx: Context) => respond(ctx, () => agentKeys().fill(personOnly(ctx), String(ctx.params.id), body(ctx)))
export const decline = (ctx: Context) => respond(ctx, () => agentKeys().decline(personOnly(ctx), String(ctx.params.id)))
export const grant = (ctx: Context) => respond(ctx, () => agentKeys().grant(personOnly(ctx), String(ctx.params.id), String(body(ctx).sessionId || '')))
export const revoke = (ctx: Context) => respond(ctx, () => agentKeys().revoke(personOnly(ctx), String(ctx.params.id), String(ctx.query.sessionId || '')))
export const value = (ctx: Context) => respond(ctx, () => agentKeys().value(personOnly(ctx), ctx.query.name))

// ── The agents ─────────────────────────────────────────────────────────

/** Asks the person in the chat, through Studio's own question card; the answer comes from their screen, not the agent. */
async function askInChat(ctx: Context, input: Record<string, any>, sessionId: string, question: string, choices: string[]): Promise<string | null> {
  const contextId = typeof input.context_id === 'string' ? input.context_id.trim() : ''
  const server = getChatRunServer() as any
  if (!contextId || !server?.requestClarification) return null
  const profile = String(ctx.state.profile?.name || 'default').trim() || 'default'
  const chat = typeof server.chatForTurnContext === 'function' ? server.chatForTurnContext(contextId, profile) : ''
  // The Yes counts for the chat the card shows in, so it must be the calling chat.
  if (!chat || (sessionId && chat !== sessionId)) return null
  const abort = new AbortController()
  const onClose = () => abort.abort()
  ctx.res.once('close', onClose)
  try {
    const result = await server.requestClarification(contextId, profile, { question, choices }, abort.signal)
    return result?.reason === 'response' ? String(result.response || '') : ''
  } catch {
    return null
  } finally {
    ctx.res.removeListener('close', onClose)
  }
}

const ALLOW_CHAT = 'Allow in this chat'
const DENY = 'No'
const ADDED = 'I added it on the Keys page'
const NOT_NOW = 'Not now'

export const tool = (ctx: Context) => respond(ctx, async () => {
  const input = body(ctx)
  const me = owner(ctx)
  const sessionId = agentChat(ctx, input)
  const from = String(input.from || '').startsWith('client:') ? String(input.from) : sessionId ? `chat:${sessionId}` : 'agent'
  switch (String(ctx.params.action || '')) {
    case 'list':
      return agentKeys().toolList(me, sessionId)
    case 'ask': {
      const out = agentKeys().toolAsk(me, { name: input.name, why: input.why, where: input.where, from, sessionId })
      if (out.saved) return out
      const answer = await askInChat(ctx, input, sessionId,
        `This chat asks for a key: ${String(input.name).toUpperCase()}${input.why ? `, to ${String(input.why).slice(0, 200)}` : ''}. Paste it on Settings → Keys (Requests), never here in the chat. Then pick "${ADDED}".`,
        [ADDED, NOT_NOW])
      if (answer === null) return { ...out, message: `${out.message} Tell the person, then carry on or stop and wait. Pass context_id to show them a card in the chat.` }
      const saved = agentKeys().has(me, input.name)
      return { ...out, saved, message: saved ? `The person added ${String(input.name).toUpperCase()}. Use it with action fetch.` : `The person has not added it (${answer || 'no answer'}). Don't ask again this turn.` }
    }
    case 'fetch':
      return agentKeys().toolFetch(me, sessionId, input as any, async (key, url) => {
        if (!sessionId) return false
        const answer = await askInChat(ctx, input, sessionId,
          `Let this chat use the key ${key.name} on ${url.host}${key.note ? ` (${key.note})` : ''}? Studio adds it to the call; the agent never sees it. A Yes holds for this chat until you take it back on Settings → Keys.`,
          [ALLOW_CHAT, DENY])
        if (answer === null) throw new KeyError(`${key.name} needs the person's Yes in this chat. Call again with context_id (the current turn's interaction context_id from Studio's instructions), or ask them to set it to always on Settings → Keys.`, 403, 'needs_yes')
        return answer === ALLOW_CHAT
      })
  }
  throw new KeyError('action is list, ask or fetch', 400)
})
