import { getDb } from '../infrastructure/database'
import {
  ACCESS_DEFAULTS_TABLE,
  ACCESS_GROUP_MEMBERS_TABLE,
  ACCESS_GROUP_PROFILES_TABLE,
  ACCESS_GROUPS_TABLE,
  USER_PROFILES_TABLE,
  USERS_TABLE,
} from '../infrastructure/database/schemas'
import { isPermission, PERMISSIONS, type Permission } from '../services/access/permissions'
import { userAccessChanged } from './user-access-updates'
import { findUserById, listUsers } from './users-store'

/** Groups and permissions of limited accounts (docs/accounts.md). */
export interface AccessGroup {
  id: number
  name: string
  description: string
  permissions: Permission[]
  members: number[]
  profiles: string[]
}

export type AccessGroupInput = Partial<Omit<AccessGroup, 'id'>>

function parsePermissions(raw: string): Permission[] {
  try {
    const value = JSON.parse(raw)
    return Array.isArray(value) ? value.filter(isPermission) : []
  } catch { return [] }
}

export function listAccessGroups(): AccessGroup[] {
  const db = getDb()
  if (!db) return []
  const rows = db.prepare(`SELECT id, name, description, permissions_json FROM ${ACCESS_GROUPS_TABLE} ORDER BY name COLLATE NOCASE`).all() as any[]
  return rows.map(row => ({
    id: Number(row.id),
    name: row.name,
    description: row.description,
    permissions: parsePermissions(row.permissions_json),
    members: (db.prepare(`SELECT user_id FROM ${ACCESS_GROUP_MEMBERS_TABLE} WHERE group_id = ? ORDER BY user_id`).all(row.id) as any[]).map(item => Number(item.user_id)),
    profiles: (db.prepare(`SELECT profile_name FROM ${ACCESS_GROUP_PROFILES_TABLE} WHERE group_id = ? ORDER BY profile_name`).all(row.id) as any[]).map(item => String(item.profile_name)),
  }))
}

export const getAccessGroup = (id: number) => listAccessGroups().find(group => group.id === id) ?? null

/** Creates the group (`id` null) or changes the given fields of one. */
export function saveAccessGroup(id: number | null, input: AccessGroupInput): AccessGroup | null {
  const db = getDb()
  if (!db) return null
  const before = id == null ? null : getAccessGroup(id)
  if (id != null && !before) return null
  const next = { name: '', description: '', permissions: [], members: [], profiles: [], ...before, ...input }
  const now = Date.now()
  db.exec('BEGIN')
  let groupId = id
  try {
    if (groupId == null) {
      groupId = Number(db.prepare(`INSERT INTO ${ACCESS_GROUPS_TABLE} (name, description, permissions_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`)
        .run(next.name, next.description, JSON.stringify(next.permissions), now, now).lastInsertRowid)
    } else {
      db.prepare(`UPDATE ${ACCESS_GROUPS_TABLE} SET name = ?, description = ?, permissions_json = ?, updated_at = ? WHERE id = ?`)
        .run(next.name, next.description, JSON.stringify(next.permissions), now, groupId)
    }
    db.prepare(`DELETE FROM ${ACCESS_GROUP_MEMBERS_TABLE} WHERE group_id = ?`).run(groupId)
    db.prepare(`DELETE FROM ${ACCESS_GROUP_PROFILES_TABLE} WHERE group_id = ?`).run(groupId)
    for (const user of new Set(next.members)) db.prepare(`INSERT INTO ${ACCESS_GROUP_MEMBERS_TABLE} (group_id, user_id) VALUES (?, ?)`).run(groupId, user)
    for (const profile of new Set(next.profiles)) db.prepare(`INSERT INTO ${ACCESS_GROUP_PROFILES_TABLE} (group_id, profile_name) VALUES (?, ?)`).run(groupId, profile)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  for (const user of new Set([...(before?.members ?? []), ...next.members])) userAccessChanged(user)
  return getAccessGroup(groupId)
}

export function deleteAccessGroup(id: number): boolean {
  const db = getDb()
  const group = getAccessGroup(id)
  if (!db || !group) return false
  db.exec('BEGIN')
  try {
    for (const table of [ACCESS_GROUP_MEMBERS_TABLE, ACCESS_GROUP_PROFILES_TABLE]) db.prepare(`DELETE FROM ${table} WHERE group_id = ?`).run(id)
    db.prepare(`DELETE FROM ${ACCESS_GROUPS_TABLE} WHERE id = ?`).run(id)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  for (const user of group.members) userAccessChanged(user)
  return true
}

export function defaultPermissions(): Permission[] {
  const saved = new Map((getDb()?.prepare(`SELECT permission, allowed FROM ${ACCESS_DEFAULTS_TABLE}`).all() as any[] | undefined ?? [])
    .map(row => [String(row.permission), Number(row.allowed) === 1]))
  return PERMISSIONS.filter(item => saved.get(item.key) ?? item.default).map(item => item.key)
}

export function saveDefaultPermissions(allowed: Permission[]): void {
  const db = getDb()
  if (!db) return
  const wanted = new Set(allowed)
  const save = db.prepare(`INSERT INTO ${ACCESS_DEFAULTS_TABLE} (permission, allowed) VALUES (?, ?) ON CONFLICT(permission) DO UPDATE SET allowed = excluded.allowed`)
  db.exec('BEGIN')
  try {
    for (const item of PERMISSIONS) save.run(item.key, wanted.has(item.key) ? 1 : 0)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  for (const user of listUsers()) if (user.role !== 'super_admin') userAccessChanged(user.id)
}

/** The defaults plus everything the account's groups add. Nothing for an unknown or disabled account. */
export function permissionsForUser(userId: number): Set<Permission> {
  const user = findUserById(userId)
  if (!user || user.status !== 'active') return new Set()
  if (user.role === 'super_admin') return new Set(PERMISSIONS.map(item => item.key))
  const groups = getDb()!.prepare(
    `SELECT g.permissions_json FROM ${ACCESS_GROUPS_TABLE} g JOIN ${ACCESS_GROUP_MEMBERS_TABLE} m ON m.group_id = g.id WHERE m.user_id = ?`,
  ).all(userId) as Array<{ permissions_json: string }>
  return new Set([...defaultPermissions(), ...groups.flatMap(group => parsePermissions(group.permissions_json))])
}

/** The limited accounts that may use a profile, directly or through a group. */
export function limitedAccountsOfProfile(profile: string): number[] {
  const rows = getDb()?.prepare(
    `SELECT id FROM ${USERS_TABLE} WHERE role <> 'super_admin' AND id IN (
       SELECT user_id FROM ${USER_PROFILES_TABLE} WHERE profile_name = ?
       UNION SELECT m.user_id FROM ${ACCESS_GROUP_MEMBERS_TABLE} m JOIN ${ACCESS_GROUP_PROFILES_TABLE} p ON p.group_id = m.group_id WHERE p.profile_name = ?
     )`,
  ).all(profile, profile) as Array<{ id: number }> | undefined
  return (rows ?? []).map(row => Number(row.id))
}
