import { builtinAgentPermissionModes } from '../contracts/agents/permission-mode'
import type { Context } from 'koa'
import { listAgentStatuses } from '../services/agents/inventory'
import {
  getAgentAvailabilitySnapshot,
  getAgentStatusSnapshot,
} from '../public/agent-status-registry'

/** An agent the account has no permission for (docs/accounts.md) looks not installed, so no picker offers it. */
const forAccount = <T extends { id: string }>(ctx: Context, agents: T[]) => agents.map(agent => {
  const needs = agent.id === 'hermes' ? null : agent.id === 'ekko-agent' ? 'agents.ekko' : 'agents.coding'
  return !needs || !ctx.state.permissions || ctx.state.permissions.has(needs) ? agent
    : { ...agent, installed: false, available: false, source: 'not-installed' }
})

async function plugins(ctx: Context) {
  if (!ctx.state.user || ctx.state.sessionShare) return []
  const agents = await listAgentStatuses({ userId: ctx.state.user.id, profile: ctx.state.profile?.name || 'default' }, 'plugin')
  return agents.map(({ status, ...descriptor }) => ({
    ...descriptor, installed: status.installed, available: status.installed, source: 'plugin', version: status.version,
  }))
}
export async function availability(ctx: Context) {
  const snapshot = getAgentAvailabilitySnapshot()
  ctx.body = { ...snapshot, agents: forAccount(ctx, [...snapshot.agents.map(agent => ({ ...agent, permissionModes: builtinAgentPermissionModes(agent.id) })), ...await plugins(ctx)]) }
}

export async function status(ctx: Context) {
  const snapshot = getAgentStatusSnapshot()
  ctx.body = { ...snapshot, agents: forAccount(ctx, [...snapshot.agents.map(agent => ({ ...agent, permissionModes: builtinAgentPermissionModes(agent.id) })), ...await plugins(ctx)]) }
}
