import type { Context } from 'koa'
import { savedContexts } from '../services/saved-context/service'

/** Saved contexts (docs/saved-context.md): list, save, restore, delete through Argos. */
export async function tool(ctx: Context) {
  try {
    const input = ((ctx.request as any).body || {}) as Record<string, any>
    const action = String((ctx.params as Record<string, string>).action || '')
    ctx.body = await savedContexts().run(action, { ...input, sessionId: input.sessionId || input.session_id }, ctx.state.user ?? null)
  } catch (error) {
    const status = Number((error as { status?: number })?.status)
    ctx.status = status >= 400 && status < 600 ? status : 500
    ctx.body = { error: error instanceof Error ? error.message : String(error) }
  }
}
