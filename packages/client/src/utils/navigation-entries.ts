import type { RouteLocationRaw } from 'vue-router'
import type { InstalledPlugin } from '@/api/studio/plugins'
import { pluginNavigation, pluginPageLocation } from '@/plugins/navigation'
import { mayUse } from './access'
import { pluginNavigationId } from '../../../shared/navigation-settings'

/** Pages a limited account only sees with the permission. */
const NEEDS: Record<string, string> = {
  person: 'agents.ekko', group: 'agents.group_chat', workflow: 'agents.workflows', artifacts: 'workspace.artifacts', studioPlugins: 'agents.plugins',
}

export interface NavigationEntry {
  id: string
  label?: string
  title?: string
  path?: string
  avatar?: string
  icon?: string
  to: RouteLocationRaw
  plugin?: InstalledPlugin
  viewId?: string
}

// Agents shows for every signed-in user (upstream); the fork's machine pages are super-admin only.
export const builtinNavigationEntries = (canManageAgents = false): NavigationEntry[] => ([
  { key: 'person', route: 'hermes.person', label: 'person.subtitle', avatar: '/person/idle.gif' },
  { key: 'chat', route: 'hermes.chat', label: 'sidebar.singleChat', path: 'M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z' },
  // Kanban icon: boards you make for your chats, and each project's board (docs/chat-board.md).
  { key: 'boards', route: 'boards', label: 'chatBoard.nav', path: 'M4 4h4v16H4zM10 4h4v10h-4zM16 4h4v13h-4z' },
  // Shapes icon: what chats made for you to look at and keep (docs/artifacts.md).
  { key: 'artifacts', route: 'artifacts', label: 'artifacts.nav', path: 'M4 4h7v7H4zM13 4l7 7h-7zM17.5 13a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7M4 13h7v7H4z' },
  { key: 'group', route: 'hermes.groupChat', label: 'sidebar.groupChat', path: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75' },
  { key: 'workflow', route: 'hermes.workflow', label: 'sidebar.workflow', path: 'M8 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0M22 6a3 3 0 1 1-6 0 3 3 0 0 1 6 0M22 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0M8 12h3a4 4 0 0 0 4-4V6M8 12h3a4 4 0 0 1 4 4v2' },
  { key: 'history', route: 'hermes.history', label: 'sidebar.history', path: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v5l3 2' },
  { key: 'connections', route: 'hermes.connections', label: 'sidebar.connections', path: 'M3 4h14a1 1 0 0 1 1 1v4M3 4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h9M7 16v4M5 20h7M15 9h6a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-6a1 1 0 0 1-1-1V10a1 1 0 0 1 1-1M17 18h2' },
  // Phone icon: emulators, phones and BlueStacks over adb.
  ...(canManageAgents ? [{ key: 'android', route: 'android', label: 'android.nav', path: 'M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2M11 18h2' }] : []),
  // Pulse icon: processes, resources and Docker on this machine.
  ...(canManageAgents ? [{ key: 'system', route: 'system', label: 'system.nav', path: 'M22 12h-4l-3 9L9 3l-3 9H2' }] : []),
  // Flask icon: throwaway apps and an agent test (docs/test-lab.md).
  ...(canManageAgents ? [{ key: 'testLab', route: 'testLab', label: 'testLab.nav', path: 'M9 3h6M10 3v6L4.5 19a1.5 1.5 0 0 0 1.3 2h12.4a1.5 1.5 0 0 0 1.3-2L14 9V3M7 15h10' }] : []),
  { key: 'agents', route: 'hermes.agentManager', label: 'sidebar.agentManager', path: 'M12 8V4H8M7 8h10a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3v-6a3 3 0 0 1 3-3M2 14h2M20 14h2M9 13v2M15 13v2' },
  // Chip icon: the models Studio talks to.
  { key: 'models', route: 'hermes.models', label: 'sidebar.models', path: 'M6 6h12v12H6zM10 10h4v4h-4zM9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4' },
  { key: 'usage', route: 'hermes.usage', label: 'sidebar.usage', path: 'M3 12h4v9H3zM10 7h4v14h-4zM17 3h4v18h-4z' },
  { key: 'studioPlugins', route: 'studio.plugins', label: 'studioPlugins.title' },
  // Fork entry: what changed upstream (Hermes Agent and Ekko Studio). The fork has no API Relay page.
  { key: 'upstream', route: 'hermes.upstream', label: 'sidebar.upstream', path: 'M12 3v12m0-12-4 4m4-4 4 4M5 14v4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4' },
]).filter(entry => !NEEDS[entry.key] || mayUse(NEEDS[entry.key]!)).map(entry => ({ id: entry.key, label: entry.label, path: 'path' in entry ? entry.path : undefined,
  avatar: 'avatar' in entry ? entry.avatar : undefined, to: { name: entry.route } }))

export function navigationCatalog(plugins: InstalledPlugin[], canManageAgents = false): NavigationEntry[] {
  return [...builtinNavigationEntries(canManageAgents), ...plugins.filter(plugin => plugin.status === 'active' && mayUse('agents.plugins')).flatMap(plugin =>
    pluginNavigation(plugin).map(view => ({ id: pluginNavigationId(plugin.manifest.id, view.id), title: view.title, icon: view.icon,
      plugin, viewId: view.id, to: pluginPageLocation(plugin, view.id) }))) ]
}

export function selectedNavigationEntries(catalog: NavigationEntry[], items: string[]) {
  const entries = new Map(catalog.map(entry => [entry.id, entry]))
  return items.flatMap(id => { const entry = entries.get(id); return entry ? [entry] : [] })
}

/** Sort only displayed slots, preserving entries hidden by account permissions. */
export function reorderNavigationEntries(items: string[], visibleOrder: string[]) {
  const visible = new Set(visibleOrder)
  let index = 0
  return items.map(id => visible.has(id) ? visibleOrder[index++]! : id)
}
