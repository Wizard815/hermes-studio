import { Client, SSEClientTransport, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { config } from '../../public/config'
import { logger } from '../../public/logging'
import { killOwnedProcessTree } from '../../public/process-tree'
import { getActiveProfileName, getProfileDir, readConfigYamlForProfile } from '../../public/profile-config'
import { isPluginMcpServerName } from '../../public/plugin-mcp'

/**
 * MCP gateway (docs/mcp-directory.md#gateway). Studio-cli on another machine
 * connects with Studio's address and a login token and uses the MCP servers
 * a Hermes profile already has (config.yaml `mcp_servers`, secrets in the
 * profile's .env as `${MCP_...}`). Studio relays: an HTTP server gets Studio's
 * stored headers, a command server is started here and kept, one per server,
 * until it is quiet for a while.
 *
 * Nothing is reachable until both are true: STUDIO_MCP_GATEWAY=on, and the
 * super admin listed that server for that profile in
 * HERMES_WEB_UI_HOME/mcp-gateway.json (PUT /api/studio/mcp-gateway/settings).
 * Studio's own managed servers (they carry run credentials) and money apps
 * are never offered.
 */
export const MCP_GATEWAY_ENV = 'STUDIO_MCP_GATEWAY'
export const MCP_GATEWAY_MAX_BODY = 1 << 20
const CALL_TIMEOUT_MS = 120_000
const CONNECT_TIMEOUT_MS = 30_000
const IDLE_MS = 10 * 60_000
const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']

const MONEY_APPS = /coinpile|firefly|plaid/i
const MANAGED_PREFIX = /^(ekko-studio|hermes-studio|hermes-web-ui)(-|$)/i
const PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

export class GatewayError extends Error {
  constructor(message: string, public status = 400, public code = '') { super(message) }
}

export function mcpGatewayEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return /^(1|true|yes|on)$/i.test(String(env[MCP_GATEWAY_ENV] || '').trim())
}

function numberEnv(name: string, fallback: number): number {
  const value = Number(process.env[name])
  return Number.isFinite(value) && value > 0 ? value : fallback
}
const callTimeout = () => numberEnv('STUDIO_MCP_GATEWAY_TIMEOUT_MS', CALL_TIMEOUT_MS)
const idleTime = () => numberEnv('STUDIO_MCP_GATEWAY_IDLE_MS', IDLE_MS)

export function validServerName(name: unknown): name is string {
  return typeof name === 'string' && name.trim().length > 0 && name.length <= 128 && !/[/\\\x00-\x1f]/.test(name)
}

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** House rule: money apps never leave Studio. Checks the name and what it runs or reaches. */
export function isMoneyApp(name: string, raw: Record<string, any> = {}): boolean {
  const reach = [name, raw.command, ...(Array.isArray(raw.args) ? raw.args : []), raw.url].filter(v => typeof v === 'string').join(' ')
  return MONEY_APPS.test(reach)
}

function isStudioManaged(name: string, raw: Record<string, any>): boolean {
  return MANAGED_PREFIX.test(name) || isPluginMcpServerName(name)
    || (isRecord(raw.env) && String(raw.env.HERMES_WEB_UI_MANAGED_MCP || '') === '1')
}

export type GatewayTransport = 'stdio' | 'http' | 'sse'

function transportOf(raw: Record<string, any>): GatewayTransport {
  const value = String(raw.transport || raw.type || '').toLowerCase()
  if (value === 'sse') return 'sse'
  if (value === 'http' || value === 'streamable_http' || value === 'streamablehttp' || raw.url) return 'http'
  return 'stdio'
}

// --- Settings: which servers each profile offers ---

export interface McpGatewaySettings { profiles: Record<string, string[]> }

export function mcpGatewayFile(): string {
  return join(config.appHome, 'mcp-gateway.json')
}

export function readMcpGatewaySettings(): McpGatewaySettings {
  let raw: any = {}
  try { statSync(mcpGatewayFile()); raw = JSON.parse(readFileSync(mcpGatewayFile(), 'utf8')) } catch { raw = {} }
  const profiles: Record<string, string[]> = {}
  for (const [profile, names] of Object.entries(isRecord(raw.profiles) ? raw.profiles : {})) {
    if (!PROFILE_NAME.test(profile) || !Array.isArray(names)) continue
    profiles[profile] = [...new Set(names.filter(validServerName))].sort()
  }
  return { profiles }
}

export function saveMcpGatewaySetting(profile: string, server: unknown, exposed: unknown): McpGatewaySettings {
  if (!PROFILE_NAME.test(profile)) throw new GatewayError('Unknown profile name')
  if (!validServerName(server)) throw new GatewayError('Name the server: { "server": "name", "exposed": true }')
  if (typeof exposed !== 'boolean') throw new GatewayError('exposed must be true or false')
  if (exposed && isMoneyApp(server)) throw new GatewayError('Money apps are never offered through the gateway', 403, 'MCP_GATEWAY_MONEY')
  const settings = readMcpGatewaySettings()
  const names = new Set(settings.profiles[profile] || [])
  if (exposed) names.add(server)
  else names.delete(server)
  settings.profiles[profile] = [...names].sort()
  if (!settings.profiles[profile].length) delete settings.profiles[profile]
  const path = mcpGatewayFile()
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 })
  renameSync(temp, path)
  return settings
}

// --- Server definitions from the Hermes profile ---

interface ServerDef { name: string; profile: string; transport: GatewayTransport; raw: Record<string, any> }

export function gatewayProfile(requested?: string): string {
  return requested || getActiveProfileName() || 'default'
}

/** The profile's servers that could be offered at all (not Studio's own, not money, not switched off). */
async function profileServers(profile: string): Promise<ServerDef[]> {
  const cfg = await readConfigYamlForProfile(profile).catch(() => ({} as Record<string, any>))
  const servers = isRecord(cfg.mcp_servers) ? cfg.mcp_servers : {}
  return Object.entries(servers)
    .filter((entry): entry is [string, Record<string, any>] => validServerName(entry[0]) && isRecord(entry[1]))
    .filter(([name, raw]) => raw.enabled !== false && !isStudioManaged(name, raw) && !isMoneyApp(name, raw))
    .map(([name, raw]) => ({ name, profile, transport: transportOf(raw), raw }))
}

async function exposedServers(profile: string): Promise<ServerDef[]> {
  const allowed = new Set(readMcpGatewaySettings().profiles[profile] || [])
  return (await profileServers(profile)).filter(server => allowed.has(server.name))
}

function oneLine(value: unknown, max = 160): string {
  if (typeof value !== 'string') return ''
  // Descriptions are free text: drop anything that looks like an address or a key.
  return value.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<link>').replace(/\b[A-Za-z0-9_\-]{32,}\b/g, '***')
    .replace(/\s+/g, ' ').trim().slice(0, max)
}

export interface GatewayServerView {
  name: string
  description: string
  source: string
  transport: GatewayTransport
  /** Known once Studio has listed the server's tools; null before that. */
  tools: number | null
}

export async function listGatewayServers(profile: string): Promise<GatewayServerView[]> {
  return (await exposedServers(profile)).map(server => ({
    name: server.name,
    description: oneLine(server.raw.description),
    source: `Hermes profile ${profile}`,
    transport: server.transport,
    tools: connections.get(connectionKey(profile, server.name))?.toolCount ?? null,
  }))
}

/** For the settings view: every server that could be offered, and whether it is. */
export async function gatewaySettingsView(profile: string) {
  const allowed = new Set(readMcpGatewaySettings().profiles[profile] || [])
  const servers = (await profileServers(profile)).map(server => ({ name: server.name, transport: server.transport, exposed: allowed.has(server.name) }))
  return { profile, servers }
}

// --- Secrets: `${VAR}` from the profile's .env, and scrubbing them back out ---

function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line)
    if (!match) continue
    let value = match[2].trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1)
    out[match[1]] = value
  }
  return out
}

interface Resolved {
  transport: GatewayTransport
  url?: string
  headers: Record<string, string>
  command?: string
  args: string[]
  env: Record<string, string>
  include?: Set<string>
  exclude: Set<string>
  /** Every value that must never be shown: header and env values, the address, filled-in secrets. */
  secrets: string[]
  fingerprint: string
}

async function resolveServer(server: ServerDef): Promise<Resolved> {
  const envFile = parseEnvFile(await readFile(join(getProfileDir(server.profile), '.env'), 'utf8').catch(() => ''))
  const filled: string[] = []
  const fill = (value: unknown): string => String(value ?? '').replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_all, key: string) => {
    const secret = envFile[key]
    if (secret === undefined || secret === '') {
      throw new GatewayError(`Server "${server.name}" needs ${key}, which is not set in profile ${server.profile}'s .env. Set it on the MCP page.`, 502, 'MCP_GATEWAY_SECRET_MISSING')
    }
    filled.push(secret)
    return secret
  })
  const record = (value: unknown) => Object.fromEntries(Object.entries(isRecord(value) ? value : {}).map(([k, v]) => [k, fill(v)]))
  const raw = server.raw
  const headers = record(raw.headers ?? raw.http_headers)
  const env = record(raw.env ?? raw.environment)
  const url = raw.url || raw.serverUrl ? fill(raw.url || raw.serverUrl) : undefined
  let command = raw.command === undefined ? undefined : Array.isArray(raw.command) ? fill(raw.command[0]) : fill(raw.command)
  let args = Array.isArray(raw.args) ? raw.args.map(fill) : []
  if (Array.isArray(raw.command) && !Array.isArray(raw.args)) args = raw.command.slice(1).map(fill)
  if (server.transport === 'stdio' && !command) throw new GatewayError(`Server "${server.name}" has no command. Fix it on the MCP page.`, 502, 'MCP_GATEWAY_BAD_SERVER')
  if (server.transport !== 'stdio') {
    command = undefined
    try { if (!/^https?:$/.test(new URL(url || '').protocol)) throw new Error() } catch {
      throw new GatewayError(`Server "${server.name}" has no usable web address. Fix it on the MCP page.`, 502, 'MCP_GATEWAY_BAD_SERVER')
    }
  }
  const tools = isRecord(raw.tools) ? raw.tools : {}
  const names = (value: unknown) => Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
  const secrets = [...filled, ...Object.values(headers), ...Object.values(env)]
  if (url) {
    secrets.push(url)
    try { const parsed = new URL(url); secrets.push(parsed.origin + parsed.pathname, parsed.host, ...(parsed.password ? [parsed.password] : []), ...(parsed.username ? [parsed.username] : []), ...[...parsed.searchParams.values()]) } catch { /* checked above */ }
  }
  const resolved = {
    transport: server.transport, url, headers, command, args, env,
    include: names(tools.include).length ? new Set(names(tools.include)) : undefined,
    exclude: new Set(names(tools.exclude)),
    secrets: [...new Set(secrets.filter(value => value.length >= 4))].sort((a, b) => b.length - a.length),
  }
  const fingerprint = createHash('sha256').update(JSON.stringify(resolved)).digest('hex')
  return { ...resolved, fingerprint }
}

export function scrub(text: string, secrets: string[]): string {
  let out = String(text || '')
  for (const secret of secrets) out = out.split(secret).join('***')
  // Anything still shaped like a bearer token or a key=value secret.
  out = out.replace(/(bearer\s+)\S+/gi, '$1***').replace(/((?:token|key|secret|password|authorization)\s*[=:]\s*)\S+/gi, '$1***')
  return out.replace(/\s+/g, ' ').trim().slice(0, 300)
}

// --- Connections: one per server, closed when quiet ---

interface Connection {
  key: string
  fingerprint: string
  secrets: string[]
  client: Client
  stdio?: StdioClientTransport
  include?: Set<string>
  exclude: Set<string>
  toolCount?: number
  timer?: NodeJS.Timeout
  ready: Promise<void>
}

const connections = new Map<string, Connection>()
const connectionKey = (profile: string, name: string) => `${profile}\u0000${name}`

async function closeConnection(conn: Connection): Promise<void> {
  if (connections.get(conn.key) === conn) connections.delete(conn.key)
  if (conn.timer) clearTimeout(conn.timer)
  if (process.platform === 'win32' && conn.stdio?.pid) killOwnedProcessTree(conn.stdio.pid, () => undefined)
  await conn.client.close().catch(() => undefined)
}

export async function closeAllGatewayConnections(): Promise<void> {
  await Promise.all([...connections.values()].map(closeConnection))
}

function touch(conn: Connection): void {
  if (conn.timer) clearTimeout(conn.timer)
  conn.timer = setTimeout(() => { void closeConnection(conn) }, idleTime())
  conn.timer.unref?.()
}

async function connection(server: ServerDef): Promise<Connection> {
  const resolved = await resolveServer(server)
  const key = connectionKey(server.profile, server.name)
  const current = connections.get(key)
  if (current && current.fingerprint === resolved.fingerprint) {
    try { await current.ready } catch (error) { throw upstreamError(server, current.secrets, error, 'did not start') }
    touch(current)
    return current
  }
  if (current) await closeConnection(current) // the admin changed the server: start again
  const client = new Client({ name: 'studio-mcp-gateway', version: '1.0.0' })
  const requestInit = { headers: resolved.headers }
  let stdio: StdioClientTransport | undefined
  const transport = resolved.transport === 'sse'
    ? new SSEClientTransport(new URL(resolved.url!), { requestInit })
    : resolved.transport === 'http'
      ? new StreamableHTTPClientTransport(new URL(resolved.url!), { requestInit })
      // stderr can carry keys: never shown, never logged.
      : (stdio = new StdioClientTransport({ command: resolved.command!, args: resolved.args, env: resolved.env, stderr: 'ignore' }))
  const conn: Connection = {
    key, fingerprint: resolved.fingerprint, secrets: resolved.secrets, client, stdio,
    include: resolved.include, exclude: resolved.exclude,
    ready: client.connect(transport, { timeout: CONNECT_TIMEOUT_MS }),
  }
  connections.set(key, conn)
  client.onclose = () => { if (connections.get(key) === conn) connections.delete(key) }
  try {
    await conn.ready
  } catch (error) {
    await closeConnection(conn)
    throw upstreamError(server, conn.secrets, error, 'did not start')
  }
  touch(conn)
  return conn
}

function upstreamError(server: ServerDef, secrets: string[], error: unknown, what: string): GatewayError {
  if (error instanceof GatewayError) return error
  const detail = scrub(error instanceof Error ? error.message : String(error), secrets)
  logger.warn({ profile: server.profile, server: server.name }, `MCP gateway: server ${what}: ${detail}`)
  const hint = server.transport === 'stdio' ? ' Check that its command is installed on the Studio host.' : ' Check that it is running and that its key on the MCP page still works.'
  return new GatewayError(`MCP server "${server.name}" ${what} (${detail}).${hint}`, 502, 'MCP_GATEWAY_UPSTREAM')
}

const toolAllowed = (conn: Connection, name: string) => (!conn.include || conn.include.has(name)) && !conn.exclude.has(name)

// --- The relay: one JSON-RPC message in, one out ---

type JsonRpcId = string | number | null
const rpcResult = (id: JsonRpcId, result: unknown) => ({ jsonrpc: '2.0', id, result })
const rpcError = (id: JsonRpcId, code: number, message: string, data?: unknown) => ({ jsonrpc: '2.0', id, error: { code, message, ...(data === undefined ? {} : { data }) } })

/** Finds the offered server or throws a 404. */
export async function findGatewayServer(profile: string, name: string): Promise<ServerDef> {
  const server = validServerName(name) ? (await exposedServers(profile)).find(s => s.name === name) : undefined
  if (!server) throw new GatewayError(`No MCP server "${String(name).slice(0, 128)}" is offered through Studio's gateway. List them with GET /api/studio/mcp-gateway.`, 404, 'MCP_SERVER_UNKNOWN')
  return server
}

/**
 * Answers one JSON-RPC message for `server`. Returns null for notifications
 * (the route answers 202). Tool results pass through as data, untouched.
 */
export async function relayMcpMessage(server: ServerDef, message: unknown): Promise<object | null> {
  if (Array.isArray(message)) return rpcError(null, -32600, 'Send one JSON-RPC message per request')
  if (!isRecord(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return rpcError(null, -32600, 'Not a JSON-RPC 2.0 request')
  }
  const hasId = Object.hasOwn(message, 'id') && (typeof message.id === 'string' || typeof message.id === 'number')
  if (!hasId) return null
  const id = message.id as JsonRpcId
  const params = isRecord(message.params) ? message.params : {}
  try {
    switch (message.method) {
      case 'ping':
        return rpcResult(id, {})
      case 'initialize': {
        await connection(server)
        const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : ''
        return rpcResult(id, {
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : '2025-03-26',
          capabilities: { tools: {} },
          serverInfo: { name: `studio-gateway/${server.name}`, version: '1.0.0' },
        })
      }
      case 'tools/list': {
        const conn = await connection(server)
        const listed = await conn.client.listTools(undefined, { timeout: callTimeout() })
          .catch(error => { throw upstreamError(server, conn.secrets, error, 'did not list its tools') })
        const tools = listed.tools.filter(tool => toolAllowed(conn, String(tool.name)))
        conn.toolCount = tools.length
        return rpcResult(id, { tools })
      }
      case 'tools/call': {
        const name = typeof params.name === 'string' ? params.name : ''
        if (!name) return rpcError(id, -32602, 'tools/call needs params.name')
        const conn = await connection(server)
        if (!toolAllowed(conn, name)) return rpcError(id, -32602, `Tool "${name.slice(0, 128)}" is not offered by "${server.name}"`)
        const args = isRecord(params.arguments) ? params.arguments : {}
        const result = await conn.client.callTool({ name, arguments: args }, { timeout: callTimeout() })
          .catch(error => { throw upstreamError(server, conn.secrets, error, `did not finish ${name.slice(0, 64)}`) })
        return rpcResult(id, result)
      }
      default:
        return rpcError(id, -32601, `Studio's gateway relays tools only; ${message.method.slice(0, 64)} is not supported`)
    }
  } catch (error) {
    const err = error instanceof GatewayError ? error : upstreamError(server, [], error, 'failed')
    return rpcError(id, -32000, err.message, { code: err.code })
  }
}
