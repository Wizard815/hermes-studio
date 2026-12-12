import type { Context } from 'koa'
import { chatNotes } from '../services/chat-notes/service'

/** Chat notes (docs/chat-notes.md): small notes pinned to one chat's prompt. */
function respond(ctx: Context, work: () => unknown) {
  try {
    if (ctx.state.sessionShare) ctx.throw(403, 'Studio login required')
    ctx.body = work()
  } catch (error) {
    const status = Number((error as { status?: number })?.status)
    ctx.status = status >= 400 && status < 600 ? status : 500
    ctx.body = { error: error instanceof Error ? error.message : String(error) }
  }
}

/** The agents' tool: the calling chat is `sessionId`; changes are marked as the agent's. */
export const tool = (ctx: Context) => respond(ctx, () => {
  const input = ((ctx.request as any).body || {}) as Record<string, any>
  return chatNotes().run(String(ctx.params.action || ''), input, ctx.state.user ?? undefined, 'agent')
})

/** The chat menu's Chat notes box: the same actions, marked as the person's. */
export const person = (ctx: Context) => respond(ctx, () => {
  const input = ((ctx.request as any).body || {}) as Record<string, any>
  return chatNotes().run(String(ctx.params.action || 'list'), { ...input, sessionId: ctx.params.id }, ctx.state.user ?? undefined, 'person')
})
