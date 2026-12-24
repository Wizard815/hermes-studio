// 'apiRelay' stays a valid id so lists saved by upstream Studio still load, but
// this fork has no API Relay page: it is not a default and the rail skips it.
export const BUILTIN_NAVIGATION_IDS = ['person', 'chat', 'boards', 'artifacts', 'group', 'workflow', 'history', 'connections', 'android', 'system', 'testLab', 'agents', 'models', 'usage', 'studioPlugins', 'upstream', 'apiRelay'] as const
export type BuiltinNavigationId = typeof BUILTIN_NAVIGATION_IDS[number]
export interface NavigationSettings { items: string[] }

export const pluginNavigationId = (pluginId: string, viewId: string) => `plugin:${pluginId}/${viewId}`
export const defaultNavigationSettings = (): NavigationSettings => ({ items: BUILTIN_NAVIGATION_IDS.filter(id => id !== 'apiRelay') })

export function validateNavigationSettings(value: unknown): NavigationSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid navigation settings')
  const input = value as Record<string, unknown>
  if (Object.keys(input).some(key => key !== 'items') || !Array.isArray(input.items) || input.items.length > 201) throw new Error('Expected at most 201 navigation items')
  const items = input.items
  if (items.some(item => typeof item !== 'string' || !(
    (BUILTIN_NAVIGATION_IDS as readonly string[]).includes(item) || /^plugin:[a-z0-9][a-z0-9._-]{0,127}\/[a-z0-9][a-z0-9._-]{0,127}$/i.test(item)
  )) || new Set(items).size !== items.length) throw new Error('Invalid or duplicate navigation item')
  return { items: [...items] as string[] }
}
