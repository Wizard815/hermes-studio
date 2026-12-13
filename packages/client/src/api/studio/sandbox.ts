import { request } from '../client'

/** Sandboxes (docs/sandbox.md): throwaway containers agents make on the Studio machine. */

export interface SandboxSummary {
  id: string
  image: string
  imageId: string
  network: 'internet' | 'none'
  purpose: string
  createdAt: number
  expiresAt: number
  /** Docker's state: running, exited… or gone when the container no longer exists. */
  state: string
  repos: string[]
  /** Sites this sandbox may reach besides the allowlist. */
  allow: string[]
  /** container, or vm (a Docker Sandboxes microVM). */
  kind?: 'container' | 'vm'
  /** 'here', or the paired Studio that holds it. */
  host?: string
  /** The paired Studio it was lent to ('' for this Studio's own). */
  owner?: string
  /** The chat it belongs to ('' for one made by hand). */
  session?: string
  lastUsedAt?: number
  /** Set instead of the rest when a paired Studio did not answer. */
  error?: string
}

export interface SandboxPlacement { where: string; kind: 'container' | 'vm' }
export interface SandboxCapacity { kinds: Array<'container' | 'vm'>; running: number; max: number; free: number; vm: string }

export interface AgentSandboxStatus {
  profile: string
  enabled: boolean
  where: string
  kind: 'container' | 'vm'
  distro: string
  network: 'internet' | 'none'
  keepDays: number
  backend: string
  previousBackend: string
  installed: boolean
}

const base = '/api/studio/sandbox'

export const fetchSandboxes = () => request<{ sandboxes: SandboxSummary[]; capacity?: SandboxCapacity; placement?: SandboxPlacement; workshop?: boolean }>(base)
export const savePlacement = (placement: Partial<SandboxPlacement>) => request<{ placement: SandboxPlacement }>(`${base}/placement`, { method: 'PUT', body: JSON.stringify(placement) })
export const fetchAgentSandboxes = () => request<{ profiles: AgentSandboxStatus[] }>(`${base}/agents`)
/** `profile: "*"` turns it on or off for every profile. */
export const saveAgentSandbox = (profile: string, change: Partial<Omit<AgentSandboxStatus, 'profile' | 'backend' | 'previousBackend' | 'installed'>>) =>
  request<{ profiles: AgentSandboxStatus[] }>(`${base}/agents`, { method: 'PUT', body: JSON.stringify({ profile, ...change }) })
export interface SandboxEvent {
  at: number
  sandbox: string
  event: 'created' | 'resumed' | 'paused' | 'exec' | 'saved' | 'not_saved' | 'restored' | 'removed'
  session: string
  owner: string
  kind?: string
  command?: string
  label?: string
  exitCode?: number
  ms?: number
  reason?: string
  bytes?: number
  /** 'here' or the paired Studio that holds the sandbox. */
  host?: string
}
export const fetchSandboxHistory = (opts: { sandbox?: string; session?: string; limit?: number } = {}) => {
  const params = new URLSearchParams()
  if (opts.sandbox) params.set('sandbox', opts.sandbox)
  if (opts.session) params.set('session', opts.session)
  if (opts.limit) params.set('limit', String(opts.limit))
  const qs = params.toString()
  return request<{ events: SandboxEvent[] }>(`${base}/history${qs ? `?${qs}` : ''}`)
}
export const removeSandbox = (id: string) => request<{ sandbox: string; removed: boolean }>(`${base}/${encodeURIComponent(id)}`, { method: 'DELETE' })

/** What sandboxes with internet may reach through Studio's proxy (docs/sandbox.md). */
export interface EgressRules {
  mode: 'allowlist' | 'blocklist' | 'log'
  allow: string[]
  block: string[]
}

export interface EgressCall {
  time: number
  sandbox: string
  ip: string
  method: string
  host: string
  port: number
  allowed: boolean
  result: string
  bytesOut: number
  bytesIn: number
}

export const fetchEgressRules = () => request<{ rules: EgressRules }>(`${base}/egress`)
export const saveEgressRules = (rules: Partial<EgressRules> & { reset?: boolean }) => request<{ rules: EgressRules }>(`${base}/egress`, { method: 'PUT', body: JSON.stringify(rules) })
export const fetchNetworkLog = (opts: { sandbox?: string; blocked?: boolean; limit?: number } = {}) => {
  const q = new URLSearchParams()
  if (opts.sandbox) q.set('sandbox', opts.sandbox)
  if (opts.blocked) q.set('blocked', '1')
  if (opts.limit) q.set('limit', String(opts.limit))
  const qs = q.toString()
  return request<{ rules: EgressRules; calls: EgressCall[] }>(`${base}/network-log${qs ? `?${qs}` : ''}`)
}
