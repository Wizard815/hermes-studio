import { listProfileNamesFromDisk } from '../../public/profile-config'
import {
  defaultPermissions, deleteAccessGroup, listAccessGroups, permissionsForUser, saveAccessGroup, saveDefaultPermissions, type AccessGroupInput,
} from '../../repositories/access-store'
import { listUserProfiles, listUsers, type UserRole } from '../../repositories/users-store'
import { getAgentSandboxes } from '../sandbox/routed'
import { isPermission, PERMISSIONS, type Permission } from './permissions'

export class AccessInputError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}

/** Everything the Accounts page shows, with what each limited account ends up with. */
export async function accessOverview() {
  const users = listUsers().filter(user => user.role !== 'super_admin').map(user => ({
    id: user.id,
    permissions: [...permissionsForUser(user.id)],
    profiles: listUserProfiles(user.id).map(item => item.profile_name),
  }))
  const used = [...new Set(users.flatMap(user => user.profiles))]
  const sandboxed = await Promise.all(used.map(async name => {
    const status = await getAgentSandboxes().profileStatus(name).catch(() => null)
    return { name, sandboxed: !!status?.enabled && status.installed }
  }))
  return { permissions: PERMISSIONS, defaults: defaultPermissions(), groups: listAccessGroups(), users, sandboxes: sandboxed }
}

function cleanPermissions(value: unknown): Permission[] {
  if (!Array.isArray(value) || !value.every(isPermission)) throw new AccessInputError('Unknown permission')
  return [...new Set(value)]
}

function cleanGroup(value: unknown, id: number | null): AccessGroupInput {
  const input = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const out: AccessGroupInput = {}
  if (id == null || input.name !== undefined) {
    out.name = typeof input.name === 'string' ? input.name.trim() : ''
    if (!out.name || out.name.length > 60) throw new AccessInputError('A group needs a name of at most 60 characters')
    if (listAccessGroups().some(group => group.id !== id && group.name.toLowerCase() === out.name!.toLowerCase())) throw new AccessInputError('A group with this name already exists', 409)
  }
  if (input.description !== undefined) out.description = String(input.description ?? '').trim().slice(0, 300)
  if (input.permissions !== undefined) out.permissions = cleanPermissions(input.permissions)
  if (input.members !== undefined) {
    const limited = new Set(listUsers().filter(user => user.role !== 'super_admin').map(user => user.id))
    if (!Array.isArray(input.members) || !input.members.every(member => limited.has(member))) throw new AccessInputError('Only limited accounts can be in a group')
    out.members = input.members
  }
  if (input.profiles !== undefined) {
    const known = new Set(['default', ...listProfileNamesFromDisk()])
    if (!Array.isArray(input.profiles) || !input.profiles.every(profile => known.has(profile))) throw new AccessInputError('Unknown profile')
    out.profiles = input.profiles
  }
  return out
}

export function accountAccess(user: { id: number; role: UserRole; onlyProfile?: string }) {
  return {
    role: user.role,
    permissions: user.onlyProfile ? defaultPermissions() : [...permissionsForUser(user.id)],
    profiles: user.role === 'super_admin' ? null : user.onlyProfile ? [user.onlyProfile] : listUserProfiles(user.id).map(item => item.profile_name),
  }
}

export const changeDefaults = (permissions: unknown) => saveDefaultPermissions(cleanPermissions(permissions))

export function createGroup(input: unknown): void {
  saveAccessGroup(null, cleanGroup(input, null))
}

export function changeGroup(id: number, input: unknown): void {
  if (!saveAccessGroup(id, cleanGroup(input, id))) throw new AccessInputError('Group not found', 404)
}

export function deleteGroup(id: number): void {
  if (!deleteAccessGroup(id)) throw new AccessInputError('Group not found', 404)
}
