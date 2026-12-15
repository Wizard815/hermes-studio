import type { Context } from 'koa'
import { bashHelpView, saveBashHelpSettings } from '../services/bash-help'
import { syncHermesTerminalHint } from '../services/bash-help/hermes-hint'

/** Shell batching help (docs/bash-help.md): the default and per-profile switches. */
async function respond(ctx: Context, work: () => unknown | Promise<unknown>) {
  try {
    if (ctx.state.sessionShare) ctx.throw(403, 'Studio login required')
    ctx.body = await work()
  } catch (error: any) { ctx.status = error.status || 400; ctx.body = { error: error.message } }
}

export const getSettings = (ctx: Context) => respond(ctx, () => ({ settings: bashHelpView() }))

export const saveSettings = (ctx: Context) => respond(ctx, async () => {
  saveBashHelpSettings((ctx.request.body || {}) as Record<string, unknown>)
  // Hermes's terminal description follows the switch (terminal.file_tools_hint); new chats pick it up.
  await syncHermesTerminalHint().catch(() => undefined)
  return { settings: bashHelpView() }
})
