import { ref } from 'vue'
import { getStoredUserId, isStoredSuperAdmin } from '@/api/client'
import { onAuthInvalidated } from '@/api/auth-invalidation'
import { fetchMyAccess } from '@/api/studio/access'

const permissions = ref<Set<string> | null>(null)
let pending: Promise<void> | null = null
onAuthInvalidated(() => { permissions.value = null; pending = null })

/** Reads what the signed-in account may do, once. The server checks every request anyway. */
export function loadMyAccess(): Promise<void> {
  if (isStoredSuperAdmin() || !getStoredUserId() || permissions.value) return Promise.resolve()
  pending ??= fetchMyAccess()
    .then(({ permissions: allowed }) => { permissions.value = new Set(allowed) })
    .catch(() => { /* Unknown: show everything and let the server refuse. */ })
    .finally(() => { pending = null })
  return pending
}

/** Whether to show something that needs a permission (docs/accounts.md). */
export const mayUse = (permission: string) => isStoredSuperAdmin() || !permissions.value || permissions.value.has(permission)
