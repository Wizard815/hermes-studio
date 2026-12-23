import { limitedAccountsOfProfile } from '../../repositories/access-store'
import { getSession } from '../../repositories/session-store'
import { listUserProfiles, userCanAccessProfile, type UserRole } from '../../repositories/users-store'

export interface ChatViewer { id: number; role: UserRole; onlyProfile?: string }
export interface ChatOwnerFields { profile?: string | null; studio_user_id?: string | null; user_id?: string | null }

/** A run token held to one profile (middleware/auth.ts) reaches that one only. */
export const canUseProfile = (viewer: ChatViewer, profile: string) => viewer.role === 'super_admin'
  || (viewer.onlyProfile ? viewer.onlyProfile === profile : userCanAccessProfile(viewer.id, profile))

/** A chat without an owner (older chats, messaging, cron) shows only when nobody else limited shares its profile. */
export const mayReadUnownedChats = (viewer: ChatViewer, profile: string) =>
  limitedAccountsOfProfile(profile).every(id => id === viewer.id)

/** Limited accounts see their own chats, never someone else's in a profile they share (docs/accounts.md). */
export function canViewChat(viewer: ChatViewer | null | undefined, chat: ChatOwnerFields): boolean {
  if (!viewer || viewer.role === 'super_admin') return true
  const profile = chat.profile || 'default'
  if (!canUseProfile(viewer, profile)) return false
  return chat.studio_user_id ? String(chat.studio_user_id) === String(viewer.id) : mayReadUnownedChats(viewer, profile)
}

/** False only for a chat that exists and is not the viewer's. */
export function canViewChatId(viewer: ChatViewer | null | undefined, sessionId: string): boolean {
  if (!viewer || viewer.role === 'super_admin') return true
  const chat = getSession(sessionId)
  return !chat || canViewChat(viewer, chat)
}

/** For the chat lists: which chats to read, so hidden ones don't use up the page. */
export function chatListViewer(viewer: ChatViewer | null | undefined): { id: number; unownedProfiles: string[] } | undefined {
  if (!viewer || viewer.role === 'super_admin') return undefined
  const profiles = viewer.onlyProfile ? [viewer.onlyProfile] : listUserProfiles(viewer.id).map(item => item.profile_name)
  return { id: viewer.id, unownedProfiles: profiles.filter(profile => mayReadUnownedChats(viewer, profile)) }
}
