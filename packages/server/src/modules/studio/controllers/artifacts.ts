import type { Context } from 'koa'
import { getArtifacts } from '../services/studio-artifacts'
import { chatNotes } from '../services/chat-notes/service'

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

// --- The page: everyone their own artifacts; super admins edit the types -------

export const list = (ctx: Context) => respond(ctx, () => {
  const service = getArtifacts()
  return { artifacts: service.list(userId(ctx)), types: service.types(), feeds: service.feeds(), canEditTypes: isSuperAdmin(ctx) }
})
export const get = (ctx: Context) => respond(ctx, () => ({ artifact: getArtifacts().get(userId(ctx), id(ctx)) }))
export const create = (ctx: Context) => respond(ctx, () => {
  ctx.status = 201
  return { artifact: getArtifacts().create(userId(ctx), body(ctx), 'person').artifact }
})
export const update = (ctx: Context) => respond(ctx, () => ({ artifact: getArtifacts().update(userId(ctx), id(ctx), body(ctx), 'person').artifact }))
export const revert = (ctx: Context) => respond(ctx, () => ({ artifact: getArtifacts().revert(userId(ctx), id(ctx), body(ctx).version).artifact }))
export const remove = (ctx: Context) => respond(ctx, () => { getArtifacts().remove(userId(ctx), id(ctx)); return { removed: true } })
export const preview = (ctx: Context) => respond(ctx, () => getArtifacts().preview(userId(ctx), id(ctx)))
export const seen = (ctx: Context) => respond(ctx, () => ({ artifact: getArtifacts().reportPreview(userId(ctx), id(ctx), body(ctx)) }))
export const toPhone = (ctx: Context) => respond(ctx, () => ({ widget: getArtifacts().addToPhone(userId(ctx), id(ctx)) }))

// --- Notes: pins on the preview and asks on the whole artifact -----------------

const caller = (ctx: Context) => ({ id: ctx.state.user?.id, role: ctx.state.user?.role })
const cid = (ctx: Context) => String(ctx.params.cid || '').slice(0, 40)

export const addNote = (ctx: Context) => respond(ctx, () => {
  ctx.status = 201
  return getArtifacts().addNote(userId(ctx), id(ctx), body(ctx))
})
export const replyNote = (ctx: Context) => respond(ctx, () => ({ artifact: getArtifacts().replyNote(userId(ctx), id(ctx), cid(ctx), body(ctx).text) }))
export const markNote = (ctx: Context) => respond(ctx, () => ({ artifact: getArtifacts().markNote(userId(ctx), id(ctx), cid(ctx), body(ctx).done === true) }))
export const removeNote = (ctx: Context) => respond(ctx, () => ({ artifact: getArtifacts().removeNote(userId(ctx), id(ctx), cid(ctx)) }))
export const sendNotes = (ctx: Context) => respond(ctx, () => getArtifacts().sendNotes(userId(ctx), id(ctx), body(ctx), caller(ctx)))

export const saveType = (ctx: Context) => respond(ctx, () => ({ type: getArtifacts().saveType(body(ctx).type ?? body(ctx), ctx.params.type ? String(ctx.params.type) : undefined) }))
export const removeType = (ctx: Context) => respond(ctx, () => ({ type: getArtifacts().removeType(String(ctx.params.type || '')) }))

// --- The chats' tool (ekko_studio_use_artifacts) ---------------------------------

/** The calling chat is `sessionId`; it must be the caller's. Artifacts belong to the chat's person. */
export const tool = (ctx: Context) => respond(ctx, async () => {
  const input = body(ctx)
  const chat = chatNotes().chat(input.sessionId, ctx.state.user)
  const owner = Number(chat.studio_user_id ?? chat.user_id ?? ctx.state.user?.id)
  if (!Number.isFinite(owner)) ctx.throw(403, 'That chat has no Studio person to keep artifacts for')
  return getArtifacts().run(String(ctx.params.action || ''), input, owner, chat.id)
})
