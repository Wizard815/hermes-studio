import type { Context } from 'koa'
import { getSandbox, SandboxError } from '../services/sandbox'
import { getAgentSandboxes, getSandboxRouter } from '../services/sandbox/routed'
import { LimitedSandboxes } from '../services/sandbox/limited'
import { workshopConfigFromEnv } from '../services/sandbox/workshop'

/** Sandboxes (docs/sandbox.md): super admins only (routes/sandbox.ts), except the commands of limited accounts' agents. */

function fail(ctx: Context, error: unknown) {
  const status = error instanceof SandboxError ? error.status : (error as { status?: number })?.status
  ctx.status = typeof status === 'number' && status >= 400 && status < 600 ? status : 500
  ctx.body = { error: error instanceof Error && error.message ? error.message : 'The sandbox action failed' }
}

const body = (ctx: Context) => ((ctx.request.body && typeof ctx.request.body === 'object') ? ctx.request.body : {}) as Record<string, unknown>

export async function list(ctx: Context) {
  try { ctx.body = { sandboxes: ((await getSandboxRouter().tool('list', {})) as any).sandboxes, capacity: await getSandbox().capacity(), placement: getSandboxRouter().placement(), workshop: !!workshopConfigFromEnv() } } catch (error) { fail(ctx, error) }
}

export async function remove(ctx: Context) {
  try { ctx.body = await getSandboxRouter().tool('remove', { sandbox: ctx.params.id }) } catch (error) { fail(ctx, error) }
}

/** The agents' entry point (ekko_studio_use_sandbox): arguments are the action's fields. */
export async function tool(ctx: Context) {
  if (ctx.state.user && ctx.state.user.role !== 'super_admin') return limitedTool(ctx)
  try { ctx.body = await getSandboxRouter().tool(String(ctx.params.action || ''), body(ctx)) } catch (error) { fail(ctx, error) }
}

const limited = new LimitedSandboxes({
  tool: (action, input) => getSandboxRouter().tool(action, input),
  settings: profile => getAgentSandboxes().profileStatus(profile),
})

/** A limited account's agents, never the person: only a run's own credential gets in. */
async function limitedTool(ctx: Context) {
  try {
    if (!ctx.state.agentRunCredential || !ctx.state.profile?.name) throw new SandboxError('Super administrator privileges are required', 403)
    ctx.body = await limited.tool(ctx.state.profile.name, String(ctx.params.action || ''), body(ctx))
  } catch (error) { fail(ctx, error) }
}

/** What sandboxes with internet may reach (egress.ts). */
export async function getEgress(ctx: Context) {
  try { ctx.body = { rules: getSandbox().egressRules() } } catch (error) { fail(ctx, error) }
}

export async function setEgress(ctx: Context) {
  try { ctx.body = { rules: await getSandbox().setEgressRules(body(ctx)) } } catch (error) { fail(ctx, error) }
}

/** The calls sandboxes made through the proxy, newest first (?sandbox=ID, ?blocked=1, ?limit=N). */
export async function networkLog(ctx: Context) {
  try {
    const q = ctx.query
    ctx.body = await getSandbox().networkLog({ sandbox: q.sandbox, blocked: q.blocked === '1' || q.blocked === 'true', limit: q.limit })
  } catch (error) { fail(ctx, error) }
}

/** What happened to sandboxes here and on paired Studios, kept after they are gone (history.ts). */
export async function history(ctx: Context) {
  try {
    const q = ctx.query
    ctx.body = await getSandboxRouter().tool('history', { sandbox: q.sandbox, session: q.session, limit: q.limit })
  } catch (error) { fail(ctx, error) }
}

/** Where new sandboxes go and what kind they are, unless an agent says (router.ts). */
export async function getPlacement(ctx: Context) {
  try { ctx.body = { placement: getSandboxRouter().placement(), capacity: await getSandbox().capacity() } } catch (error) { fail(ctx, error) }
}

export async function setPlacement(ctx: Context) {
  try { ctx.body = { placement: getSandboxRouter().setPlacement(body(ctx)) } } catch (error) { fail(ctx, error) }
}

/** Agents work in a sandbox, per Hermes profile (services/sandbox/agents.ts). */
export async function getAgents(ctx: Context) {
  try { ctx.body = { profiles: await getAgentSandboxes().status() } } catch (error) { fail(ctx, error) }
}

/** `profile` is a profile's name, or "*" for every profile. */
export async function setAgents(ctx: Context) {
  try { ctx.body = { profiles: await getAgentSandboxes().save(body(ctx).profile, body(ctx)) } } catch (error) { fail(ctx, error) }
}
