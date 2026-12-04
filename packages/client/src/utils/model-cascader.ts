import type { AvailableModelGroup } from '@/api/hermes/system'

export function modelCascaderGroups(
  groups: AvailableModelGroup[],
  customModels: Record<string, string[]>,
  search: string,
  displayName: (model: string, provider: string) => string,
): AvailableModelGroup[] {
  const query = search.trim().toLocaleLowerCase()
  return groups.map(group => {
    const models = [...new Set([...group.models, ...(customModels[group.provider] || [])])]
    const providerMatches = [group.provider, group.label].some(value => value.toLocaleLowerCase().includes(query))
    return { ...group, models: !query || providerMatches ? models : models.filter(model =>
      [model, displayName(model, group.provider)].some(value => value.toLocaleLowerCase().includes(query)),
    ) }
  }).filter(group => !query || group.models.length || [group.provider, group.label].some(value => value.toLocaleLowerCase().includes(query)))
}

/**
 * One model row with the folder it sits in. Argos can name its models
 * "<server>/<family>/<model>/<profile>" (llamacpp-rocm/gemma/gemma-4-e4b/chat):
 * an OpenAI /v1/models list has no field for groups, so the grouping rides in
 * the name. Names with three or more parts show their folders as a heading
 * ("llamacpp-rocm › gemma › gemma-4-e4b") and their last part as the row;
 * plain and "vendor/model" names keep no heading.
 */
export interface ModelFolderRow {
  model: string
  folder: string
  short: string
}

export function modelFolderRows(models: string[]): ModelFolderRow[] {
  const rows = models.map(model => {
    const parts = model.split('/').filter(Boolean)
    if (parts.length < 3) return { model, folder: '', short: '' }
    return { model, folder: parts.slice(0, -1).join(' › '), short: parts[parts.length - 1] }
  })
  // keep each folder's rows together, in the order folders first appear;
  // models with no folder stay first, in their own order
  const order = new Map<string, number>()
  rows.forEach(row => { if (!order.has(row.folder)) order.set(row.folder, order.size) })
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => (a.row.folder === '' ? -1 : order.get(a.row.folder)!) - (b.row.folder === '' ? -1 : order.get(b.row.folder)!) || a.index - b.index)
    .map(({ row }) => row)
}
