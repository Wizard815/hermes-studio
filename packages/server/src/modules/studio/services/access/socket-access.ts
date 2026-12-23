import type { AuthenticatedUser } from '../../middleware/auth'
import { limitedAccountsOfProfile, permissionsForUser } from '../../repositories/access-store'
import type { Permission } from './permissions'

/** The same permission check as the HTTP routes' (middleware/access.ts), for live connections. No user means login is off. */
export function mayUse(user: AuthenticatedUser | null | undefined, permission: Permission): boolean {
  if (!user || user.role === 'super_admin') return true
  return !user.onlyProfile && permissionsForUser(user.id).has(permission)
}

/**
 * Live rooms (docs/accounts.md): administrators share one room per topic; a limited account is only
 * in its own, so it hears about its own chats and not about others in the same profile.
 */
export const topicRoom = (topic: string, user: AuthenticatedUser | null | undefined) =>
  !user || user.role === 'super_admin' ? topic : `${topic}:account:${user.id}`

/** Every room that should hear about a chat: the administrators' and that of the account it shows for. */
export function chatRooms(topic: string, chat: { profile?: string | null; studio_user_id?: string | null } | null | undefined, profile: string): string[] {
  const limited = limitedAccountsOfProfile(chat?.profile || profile)
  const viewer = chat?.studio_user_id ? chat.studio_user_id : limited.length === 1 ? limited[0] : null
  return viewer == null ? [topic] : [topic, `${topic}:account:${viewer}`]
}
