import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import type { Context } from 'koa'
import type { Artifact } from '../../../../../shared/artifacts'
import { ArtifactAsk, getArtifacts, GONE_PAGE, sharedCsp, sharedPage } from '../services/studio-artifacts'
import { chatNotes } from '../services/chat-notes/service'
import { phoneToolChat } from '../services/android/phone-chat'
import { getChatRunServer } from '../public/chat-run'
import { lastPersonMessage } from '../services/session-tasks'
import { ARTIFACT_LIMITS, DEFAULT_TYPE, oneLine } from '../../../../../shared/artifacts'

/** Artifacts (docs/artifacts.md): the page's routes and the chats' tool. */

function fail(ctx: Context, error: unknown) {
  const status = Number((error as { status?: number })?.status)
  ctx.status = status >= 400 && status < 600 ? status : 500
  ctx.body = { error: error instanceof Error ? error.message : String(error) }
}

async function respond(ctx: Context, work: () => unknown) {
  try {
    if (ctx.state.sessionShare) ctx.throw(403, 'Studio login required')
    if (!ctx.state.user) ctx.throw(401, 'Sign in to Studio first')
    ctx.body = await work()
  } catch (error) { fail(ctx, error) }
}

const body = (ctx: Context) => ((ctx.request as any).body || {}) as Record<string, any>
const userId = (ctx: Context) => Number(ctx.state.user?.id)
const id = (ctx: Context) => String(ctx.params.id || '').slice(0, 60)
const isSuperAdmin = (ctx: Context) => ctx.state.user?.role === 'super_admin'

/** An agent may not hand out links, so it isn't shown one either. */
const isAgent = (ctx: Context) => !!(ctx.state.agentRunCredential || ctx.state.runBinding)
const show = (ctx: Context, artifact: Artifact): Artifact =>
  artifact.share && isAgent(ctx) ? { ...artifact, share: { ...artifact.share, path: '' } } : artifact

// --- The page: everyone their own artifacts; super admins edit the types -------

export const list = (ctx: Context) => respond(ctx, () => {
  const service = getArtifacts()
  return { artifacts: service.list(userId(ctx)).map(artifact => show(ctx, artifact)), types: service.types(), feeds: service.feeds(), canEditTypes: isSuperAdmin(ctx), sharing: service.sharing() }
})
export const get = (ctx: Context) => respond(ctx, () => ({ artifact: show(ctx, getArtifacts().get(userId(ctx), id(ctx))), sharing: getArtifacts().sharing(), shareBase: shareBase() }))
export const create = (ctx: Context) => respond(ctx, async () => {
  const { artifact } = await getArtifacts().create(userId(ctx), body(ctx), 'person')
  ctx.status = 201
  return { artifact }
})
export const update = (ctx: Context) => respond(ctx, async () => ({ artifact: show(ctx, (await getArtifacts().update(userId(ctx), id(ctx), body(ctx), 'person')).artifact) }))
export const revert = (ctx: Context) => respond(ctx, async () => ({ artifact: show(ctx, (await getArtifacts().revert(userId(ctx), id(ctx), body(ctx).version)).artifact) }))
export const remove = (ctx: Context) => respond(ctx, () => { getArtifacts().remove(userId(ctx), id(ctx)); return { removed: true } })
export const preview = (ctx: Context) => respond(ctx, () => getArtifacts().preview(userId(ctx), id(ctx)))
export const seen = (ctx: Context) => respond(ctx, () => ({ artifact: show(ctx, getArtifacts().reportPreview(userId(ctx), id(ctx), body(ctx))) }))
export const toPhone = (ctx: Context) => respond(ctx, async () => ({ widget: await getArtifacts().addToPhone(userId(ctx), id(ctx)) }))

// --- Links that open one artifact without a Studio login ------------------------

/** Where people reach Studio from outside; the page uses its own address when this isn't set. */
const shareBase = () => (process.env.HERMES_WEB_UI_PUBLIC_URL || '').trim().replace(/\/+$/, '')

/** Making a link sends something out of the house, so a person presses it: an agent's key is refused. */
const personOnly = (ctx: Context) => { if (isAgent(ctx)) ctx.throw(403, 'Only your person can share an artifact: they press Share beside it.') }
export const share = (ctx: Context) => respond(ctx, async () => {
  personOnly(ctx)
  return { artifact: await getArtifacts().share(userId(ctx), id(ctx), body(ctx).days) }
})
export const unshare = (ctx: Context) => respond(ctx, () => {
  personOnly(ctx)
  return { artifact: getArtifacts().unshare(userId(ctx), id(ctx)) }
})

const compress = promisify(gzip)

/** GET /shared/artifacts/:token, no login. Everything that doesn't open gives the same answer. */
export async function openShared(ctx: Context) {
  let page: string | null = null
  let stack = ''
  try {
    const found = getArtifacts().shared(String(ctx.params.token || ''))
    if (found) { page = await sharedPage(found); stack = found.stack }
  } catch (error) { console.error('[artifacts] a shared link could not be drawn:', error instanceof Error ? error.message : error) }
  ctx.status = page ? 200 : 404
  ctx.type = 'text/html; charset=utf-8'
  ctx.set('Content-Security-Policy', sharedCsp(stack))
  ctx.set('Cache-Control', 'no-store')
  ctx.set('Referrer-Policy', 'no-referrer')
  ctx.set('X-Robots-Tag', 'noindex, nofollow')
  ctx.vary('Accept-Encoding')
  const html = page ?? GONE_PAGE
  // A page with a diagram carries Mermaid (3.5 MB) inline: about 1 MB zipped.
  if (html.length > 2048 && ctx.acceptsEncodings('gzip', 'identity') === 'gzip') {
    ctx.set('Content-Encoding', 'gzip')
    ctx.body = await compress(html, { level: 5 })
  } else ctx.body = html
}

export const saveType = (ctx: Context) => respond(ctx, () => ({ type: getArtifacts().saveType(body(ctx).type ?? body(ctx), ctx.params.type ? String(ctx.params.type) : undefined) }))
export const removeType = (ctx: Context) => respond(ctx, () => ({ type: getArtifacts().removeType(String(ctx.params.type || '')) }))

// --- The chats' tool (ekko_studio_use_artifacts) ---------------------------------

const ask = new ArtifactAsk({
  message: lastPersonMessage,
  card: async (chat, question, choices, signal) => await getChatRunServer()?.askInChat(chat, question, choices, signal) ?? null,
})

/**
 * Asks at the first step that costs work: `type`, before the model writes anything, else `create`.
 * A chat that already has an artifact may read a type's rules to change it, so there only `create` asks.
 */
async function allowed(ctx: Context, action: string, input: Record<string, any>, owner: number, chat: string) {
  const service = getArtifacts()
  if (action !== 'create' && !(action === 'type' && !service.list(owner, chat).length)) return { ok: true } as const
  const type = service.type(oneLine(input.type ?? input.id, 32) || DEFAULT_TYPE)
  const gone = new AbortController()
  const onClose = () => gone.abort()
  ctx.res.once('close', onClose)
  try { return await ask.allowed(chat, { type: type.name, title: oneLine(input.title, ARTIFACT_LIMITS.title) }, gone.signal) }
  finally { ctx.res.removeListener('close', onClose) }
}

/**
 * The calling chat: the run credential's, else the live turn's (`contextId`, Hermes agents), else
 * `sessionId`. It must be the caller's. Artifacts belong to the chat's person.
 */
export const tool = (ctx: Context) => respond(ctx, async () => {
  const { contextId, ...input } = body(ctx)
  const profile = String(ctx.state.profile?.name || 'default').trim() || 'default'
  const chat = chatNotes().chat(phoneToolChat({
    runSessionId: ctx.state.runBinding?.sessionId,
    contextId: typeof contextId === 'string' ? contextId : '',
    claimedSessionId: String(input.sessionId ?? ''),
    chatForContext: id => getChatRunServer()?.chatForTurnContext(id, profile) || '',
  }), ctx.state.user)
  const owner = Number(chat.studio_user_id ?? chat.user_id ?? ctx.state.user?.id)
  if (!Number.isFinite(owner)) ctx.throw(403, 'That chat has no Studio person to keep artifacts for')
  const action = String(ctx.params.action || '')
  const permission = await allowed(ctx, action, input, owner, chat.id)
  if (!permission.ok) return { made: false, message: permission.message }
  return getArtifacts().run(action, input, owner, chat.id)
})
