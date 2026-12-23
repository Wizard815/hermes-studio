import { request } from '../client'

export type PermissionCategory = 'chat' | 'agents' | 'workspace' | 'settings'
export interface PermissionDefinition { key: string; category: PermissionCategory; default: boolean; risk?: boolean }
export interface AccessGroupInput { name: string; description: string; permissions: string[]; members: number[]; profiles: string[] }
export interface AccessGroup extends AccessGroupInput { id: number }

/** Groups and permissions, and what each limited account ends up with (docs/accounts.md). */
export interface AccessOverview {
  permissions: PermissionDefinition[]
  defaults: string[]
  groups: AccessGroup[]
  users: { id: number; permissions: string[]; profiles: string[] }[]
  sandboxes: { name: string; sandboxed: boolean }[]
}

const json = (method: string, body: unknown) => ({ method, body: JSON.stringify(body) })

export const fetchAccess = () => request<AccessOverview>('/api/access')
export const fetchMyAccess = () => request<{ permissions: string[] }>('/api/access/me')
export const saveAccessDefaults = (permissions: string[]) => request<AccessOverview>('/api/access/defaults', json('PUT', { permissions }))
export const saveAccessGroup = (id: number | null, group: AccessGroupInput) =>
  request<AccessOverview>(`/api/access/groups${id === null ? '' : `/${id}`}`, json(id === null ? 'POST' : 'PUT', group))
export const deleteAccessGroup = (id: number) => request<AccessOverview>(`/api/access/groups/${id}`, { method: 'DELETE' })
export const turnOnSandbox = (profile: string) => request('/api/studio/sandbox/agents', json('PUT', { profile, enabled: true }))
