import type { Context } from 'koa'
import {
  GatewayError, MCP_GATEWAY_MAX_BODY, findGatewayServer, gatewayProfile, gatewaySettingsView, listGatewayServers,
  mcpGatewayEnabled, relayMcpMessage, saveMcpGatewaySetting,
} from '../services/mcp-gateway'

/** MCP gateway (docs/mcp-directory.md#gateway): Studio-cli uses the profile's MCP servers through Studio. */
async function respond(ctx: Context, work: (profile: string) => Promise<void>) {
  try {
    if (!mcpGatewayEnabled()) throw new GatewayError('The MCP gateway is off on this Studio. Set STUDIO_MCP_GATEWAY=on and restart Studio.', 404, 'MCP_GATEWAY_OFF')
    // A chat run's token or a shared link must not reach servers that hold Studio's keys.
    if (ctx.state.sessionShare || ctx.state.agentRunCredential) throw new GatewayError('The MCP gateway takes a Studio login token, not a chat run token or a shared link.', 403, 'MCP_GATEWAY_LOGIN')
    await work(gatewayProfile(ctx.state.profile?.name))
  } catch (error: any) {
    ctx.status = error instanceof GatewayError ? error.status : 500
    ctx.body = { error: error instanceof GatewayError ? error.message : 'The MCP gateway failed. See Studio\'s log.', ...(error?.code ? { code: error.code } : {}) }
  }
}

export const list = (ctx: Context) => respond(ctx, async profile => {
  ctx.body = { profile, servers: await listGatewayServers(profile) }
})

export const settings = (ctx: Context) => respond(ctx, async profile => {
  ctx.body = await gatewaySettingsView(profile)
})

export const saveSettings = (ctx: Context) => respond(ctx, async profile => {
  const body = (ctx.request.body || {}) as Record<string, unknown>
  saveMcpGatewaySetting(profile, body.server, body.exposed)
  ctx.body = await gatewaySettingsView(profile)
})

function bodyTooLarge(ctx: Context): boolean {
  const declared = Number(ctx.get('content-length'))
  if (Number.isFinite(declared) && declared > MCP_GATEWAY_MAX_BODY) return true
  try { return Buffer.byteLength(JSON.stringify(ctx.request.body ?? null)) > MCP_GATEWAY_MAX_BODY } catch { return true }
}

/** One MCP streamable-HTTP endpoint per offered server; plain JSON answers, no sessions. */
export const relay = (ctx: Context) => respond(ctx, async profile => {
  if (bodyTooLarge(ctx)) throw new GatewayError(`The request is larger than ${MCP_GATEWAY_MAX_BODY} bytes.`, 413, 'MCP_GATEWAY_TOO_LARGE')
  if (!ctx.is('application/json')) throw new GatewayError('Send JSON-RPC as application/json.', 415, 'MCP_GATEWAY_JSON')
  const server = await findGatewayServer(profile, String(ctx.params.name || ''))
  const answer = await relayMcpMessage(server, ctx.request.body)
  if (answer === null) { ctx.status = 202; ctx.body = ''; return }
  ctx.type = 'application/json'
  ctx.body = answer
})

/** GET on an MCP endpoint opens a server-to-client stream; the gateway has none. */
export const noStream = (ctx: Context) => respond(ctx, async () => {
  ctx.status = 405
  ctx.set('Allow', 'POST')
  ctx.body = { error: 'Studio\'s MCP gateway answers POST only.' }
})
