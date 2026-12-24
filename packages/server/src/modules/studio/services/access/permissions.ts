/**
 * What a limited account may do (docs/accounts.md). Like Open WebUI: everyone gets the defaults,
 * groups only add, and super administrators skip the list. Anything without a permission here is
 * for super administrators only.
 */
export interface PermissionDefinition {
  key: string
  category: 'chat' | 'agents' | 'workspace' | 'settings'
  /** Allowed until an administrator says otherwise. */
  default: boolean
  /** Reaches past the sandbox: the machine Studio runs on, its network, or other people's keys and agents. */
  risk?: true
}

export const PERMISSIONS = [
  { key: 'chat.files', category: 'chat', default: true },
  { key: 'chat.delete', category: 'chat', default: true },
  { key: 'chat.export', category: 'chat', default: true },
  { key: 'chat.voice', category: 'chat', default: true },
  { key: 'chat.images', category: 'chat', default: false },
  { key: 'chat.share', category: 'chat', default: false },
  { key: 'chat.full_access', category: 'chat', default: false },
  { key: 'chat.run_limits', category: 'chat', default: false },
  { key: 'agents.group_chat', category: 'agents', default: false },
  { key: 'agents.jobs', category: 'agents', default: false },
  { key: 'agents.workflows', category: 'agents', default: false },
  { key: 'agents.kanban', category: 'agents', default: false },
  { key: 'agents.work', category: 'agents', default: false, risk: true },
  { key: 'agents.browser', category: 'agents', default: false, risk: true },
  { key: 'agents.plugins', category: 'agents', default: false, risk: true },
  { key: 'agents.ekko', category: 'agents', default: false, risk: true },
  { key: 'agents.coding', category: 'agents', default: false, risk: true },
  { key: 'agents.unsandboxed', category: 'agents', default: false, risk: true },
  { key: 'workspace.artifacts', category: 'workspace', default: true },
  { key: 'workspace.memory', category: 'workspace', default: true },
  { key: 'workspace.skills', category: 'workspace', default: false },
  { key: 'workspace.keys', category: 'workspace', default: false },
  { key: 'workspace.models', category: 'workspace', default: false, risk: true },
  { key: 'workspace.files', category: 'workspace', default: false, risk: true },
  { key: 'settings.profile', category: 'settings', default: true },
  { key: 'settings.api_keys', category: 'settings', default: false },
  { key: 'settings.channels', category: 'settings', default: false, risk: true },
] as const satisfies readonly PermissionDefinition[]

export type Permission = typeof PERMISSIONS[number]['key']

const KEYS = new Set<string>(PERMISSIONS.map(item => item.key))
export const isPermission = (value: unknown): value is Permission => typeof value === 'string' && KEYS.has(value)
