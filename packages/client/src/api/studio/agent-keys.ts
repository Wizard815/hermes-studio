import { request } from '../client'

/** Agent keys (docs/agent-keys.md): Settings → Keys. Values go in, never come back. */
const base = '/api/studio/agent-keys'

export type KeyAllow = 'ask' | 'always' | 'never'

export interface AgentKey {
  id: string
  name: string
  note: string
  hosts: string[]
  inject: string
  allow: KeyAllow
  created_at: number
  updated_at: number
  used_at?: number
  uses: number
}

export interface AgentKeyRequest { id: string; name: string; why: string; where: string; from: string; session_id?: string; created_at: number }
export interface AgentKeyGrant { key_id: string; session_id: string; at: number }
export interface AgentKeyList { keys: AgentKey[]; requests: AgentKeyRequest[]; grants: AgentKeyGrant[] }

export interface AgentKeyInput { name?: string; value?: string; note?: string; hosts?: string[]; inject?: string; allow?: KeyAllow }

export const fetchAgentKeys = () => request<AgentKeyList>(base)
export const addAgentKey = (input: AgentKeyInput) => request<AgentKey>(base, { method: 'POST', body: JSON.stringify(input) })
export const updateAgentKey = (id: string, input: AgentKeyInput) =>
  request<AgentKey>(`${base}/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) })
export const removeAgentKey = (id: string) => request<{ ok: true }>(`${base}/${encodeURIComponent(id)}`, { method: 'DELETE' })
export const fillAgentKeyRequest = (id: string, input: AgentKeyInput) =>
  request<AgentKey>(`${base}/requests/${encodeURIComponent(id)}/fill`, { method: 'POST', body: JSON.stringify(input) })
export const declineAgentKeyRequest = (id: string) =>
  request<{ ok: true }>(`${base}/requests/${encodeURIComponent(id)}/decline`, { method: 'POST', body: '{}' })
export const revokeAgentKeyGrant = (id: string, sessionId: string) =>
  request<{ ok: true }>(`${base}/${encodeURIComponent(id)}/grants?sessionId=${encodeURIComponent(sessionId)}`, { method: 'DELETE' })
