import type { DropdownOption } from 'naive-ui'
import { h, type VNode, type VNodeChild } from 'vue'

export type SessionMenuIconName =
  | 'outline'
  | 'pin'
  | 'rename'
  | 'archive'
  | 'workspace'
  | 'model'
  | 'category'
  | 'export'
  | 'open-new'
  | 'link'
  | 'copy'
  | 'herdr'
  | 'studio'
  | 'limits'
  | 'notes'
  | 'pr'

interface ActiveSessionMenuLabels {
  outline: string
  rename: string
  open: string
  copyId: string
  /** "Run limits" (docs/agent-limits.md); left out when not given. */
  runLimits?: string
  /** "Chat notes" (docs/chat-notes.md); left out when not given. */
  chatNotes?: string
  /** "Pull requests" (docs/chat-prs.md); left out when not given. */
  pullRequests?: string
  /** "Return to Studio" for a chat elevated to herdr; left out when not given. */
  returnToStudio?: string
}

interface ActiveSessionMenuAvailability {
  canRename: boolean
  canOpen: boolean
}

interface SessionContextMenuLabels {
  pin: string
  unpin: string
  rename: string
  archive: string
  workspace: string
  model: string
  category: string
  export: string
  exportFull: string
  exportCompressed: string
  open: string
  copyLink: string
  copyId: string
  /** "Elevate to herdr" (or "Open in herdr" once elevated); needed when `includeHerdr` is set. */
  openInHerdr?: string
  /** "Return to Studio"; needed when `elevated` is set. */
  returnToStudio?: string
  /** "Move to project…" (docs/projects.md); needed when `includeProject` is set. */
  moveToProject?: string
}

interface BuildSessionContextMenuOptions {
  pinned: boolean
  includeArchive: boolean
  includeModel: boolean
  /** "Elevate to herdr" (super admins, herdr on, a chat that can be a herdr space). */
  includeHerdr?: boolean
  /** The chat is elevated to herdr: "Return to Studio" is offered too. */
  elevated?: boolean
  /** "Move to project…" (super admins, a chat that is in no project yet). */
  includeProject?: boolean
  categoryChildren: DropdownOption[]
  labels: SessionContextMenuLabels
}

function iconChildren(name: SessionMenuIconName): VNodeChild[] {
  switch (name) {
    case 'outline':
      return [
        h('circle', { cx: 5, cy: 6, r: 1 }),
        h('circle', { cx: 5, cy: 12, r: 1 }),
        h('circle', { cx: 5, cy: 18, r: 1 }),
        h('path', { d: 'M9 6h10M9 12h10M9 18h10' }),
      ]
    case 'pin':
      return [
        h('path', { d: 'M8 4h8' }),
        h('path', { d: 'M9 4v6l-2 4v2h10v-2l-2-4V4' }),
        h('path', { d: 'M12 16v5' }),
      ]
    case 'rename':
      return [
        h('path', { d: 'M12 20h9' }),
        h('path', { d: 'M16.5 3.5a2.12 2.12 0 0 1 3 3L8 18l-4 1 1-4z' }),
      ]
    case 'archive':
      return [
        h('rect', { x: 3, y: 4, width: 18, height: 5, rx: 1 }),
        h('path', { d: 'M5 9v11h14V9M10 13h4' }),
      ]
    case 'workspace':
      return [
        h('path', { d: 'M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z' }),
      ]
    case 'model':
      return [
        h('path', { d: 'm12 3 1.4 4.1L17.5 9l-4.1 1.4L12 14.5l-1.4-4.1L6.5 9l4.1-1.4z' }),
        h('path', { d: 'm18.5 15 .7 2.1 2.1.7-2.1.7-.7 2.1-.7-2.1-2.1-.7 2.1-.7z' }),
      ]
    case 'category':
      return [
        h('path', { d: 'M4 4h6l10 10-6 6L4 10z' }),
        h('circle', { cx: 8.5, cy: 8.5, r: 1 }),
      ]
    case 'export':
      return [
        h('path', { d: 'M12 3v11' }),
        h('path', { d: 'm8 10 4 4 4-4' }),
        h('path', { d: 'M5 15v4h14v-4' }),
      ]
    case 'open-new':
      return [
        h('path', { d: 'M14 3h7v7M21 3l-9 9' }),
        h('path', { d: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6' }),
      ]
    case 'link':
      return [
        h('path', { d: 'M10 13a5 5 0 0 0 7.1.1l2-2a5 5 0 0 0-7.1-7.1l-1.1 1.1' }),
        h('path', { d: 'M14 11a5 5 0 0 0-7.1-.1l-2 2A5 5 0 0 0 12 20l1.1-1.1' }),
      ]
    case 'copy':
      return [
        h('rect', { x: 9, y: 9, width: 12, height: 12, rx: 2 }),
        h('path', { d: 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' }),
      ]
    case 'pr':
      return [
        h('circle', { cx: '6', cy: '6', r: '2' }),
        h('circle', { cx: '6', cy: '18', r: '2' }),
        h('circle', { cx: '18', cy: '18', r: '2' }),
        h('path', { d: 'M6 8v8' }),
        h('path', { d: 'M18 16V9a3 3 0 0 0-3-3h-4' }),
      ]
    case 'notes':
      // A pinned note.
      return [
        h('path', { d: 'M5 3h14v18l-7-4-7 4z' }),
        h('path', { d: 'M9 8h6' }),
        h('path', { d: 'M9 12h4' }),
      ]
    case 'limits':
      // A gauge: the run's limits.
      return [
        h('path', { d: 'M4 18a8 8 0 1 1 16 0' }),
        h('path', { d: 'm12 18 4-6' }),
      ]
    case 'herdr':
      // The header's "Elevate to herdr" button icon: a split terminal.
      return [
        h('path', { d: 'M3 4h18v16H3zM12 4v16M3 12h9M7 8l2 2-2 2' }),
      ]
    case 'studio':
      // Back to Studio: an arrow out of the terminal.
      return [
        h('path', { d: 'M14 4h7v16h-7' }),
        h('path', { d: 'M10 12H3m3-3-3 3 3 3' }),
      ]
  }
}

export function renderSessionMenuIcon(name: SessionMenuIconName): VNode {
  return h('svg', {
    class: 'session-menu-icon',
    'data-session-menu-icon': name,
    width: 16,
    height: 16,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 1.7,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
  }, iconChildren(name))
}

function actionOption(
  label: string,
  key: string,
  iconName: SessionMenuIconName,
  extra: Partial<DropdownOption> = {},
): DropdownOption {
  return {
    ...extra,
    label,
    key,
    icon: () => renderSessionMenuIcon(iconName),
  } as DropdownOption
}

export function buildActiveSessionMenuOptions(
  labels: ActiveSessionMenuLabels,
  availability: ActiveSessionMenuAvailability = { canRename: true, canOpen: true },
): DropdownOption[] {
  return [
    actionOption(labels.outline, 'outline', 'outline'),
    actionOption(labels.copyId, 'copy-id', 'copy'),
    actionOption(labels.rename, 'rename', 'rename', { disabled: !availability.canRename }),
    actionOption(labels.open, 'open-link', 'open-new', { disabled: !availability.canOpen }),
    ...(labels.chatNotes ? [actionOption(labels.chatNotes, 'chat-notes', 'notes', { disabled: !availability.canRename })] : []),
    ...(labels.pullRequests ? [actionOption(labels.pullRequests, 'chat-prs', 'pr', { disabled: !availability.canRename })] : []),
    ...(labels.runLimits ? [actionOption(labels.runLimits, 'run-limits', 'limits', { disabled: !availability.canRename })] : []),
    ...(labels.returnToStudio ? [actionOption(labels.returnToStudio, 'return-studio', 'studio')] : []),
  ]
}

/**
 * The chat header's menu with herdr's actions as a "herdr" group (phones in
 * herdr mode, where the header row has room for one menu only).
 */
export function withHerdrMenuGroup(
  options: DropdownOption[],
  label: string,
  items: Array<{ key: string; label: string; disabled?: boolean }>,
): DropdownOption[] {
  if (!items.length) return options
  return [
    ...options,
    { type: 'divider', key: 'herdr-divider' },
    {
      type: 'group',
      key: 'herdr-group',
      label,
      children: items.map(item => ({ key: `herdr:${item.key}`, label: item.label, disabled: !!item.disabled })),
    },
  ]
}

export function buildSessionContextMenuOptions({
  pinned,
  includeArchive,
  includeModel,
  includeHerdr = false,
  elevated = false,
  includeProject = false,
  categoryChildren,
  labels,
}: BuildSessionContextMenuOptions): DropdownOption[] {
  const options: DropdownOption[] = [
    actionOption(pinned ? labels.unpin : labels.pin, 'pin', 'pin'),
    actionOption(labels.rename, 'rename', 'rename'),
  ]

  if (includeArchive) {
    options.push(actionOption(labels.archive, 'archive', 'archive'))
  }

  options.push(actionOption(labels.workspace, 'workspace', 'workspace'))

  if (includeModel) {
    options.push(actionOption(labels.model, 'model', 'model'))
  }

  options.push(actionOption(labels.category, 'category', 'category', {
    children: categoryChildren,
  }))
  if (includeProject && labels.moveToProject) {
    options.push(actionOption(labels.moveToProject, 'project', 'category'))
  }
  options.push(actionOption(labels.export, 'export', 'export', {
    children: [
      {
        label: labels.exportFull,
        key: 'export-full',
        children: [
          { label: 'JSON', key: 'export-full-json' },
          { label: 'TXT', key: 'export-full-txt' },
        ],
      },
      {
        label: labels.exportCompressed,
        key: 'export-compressed',
        children: [
          { label: 'JSON', key: 'export-compressed-json' },
          { label: 'TXT', key: 'export-compressed-txt' },
        ],
      },
    ],
  }))
  if (includeHerdr && labels.openInHerdr) {
    options.push(actionOption(labels.openInHerdr, 'open-herdr', 'herdr'))
    if (elevated && labels.returnToStudio) options.push(actionOption(labels.returnToStudio, 'return-studio', 'studio'))
  }
  options.push(actionOption(labels.open, 'open-link', 'open-new'))
  options.push(actionOption(labels.copyLink, 'copy-link', 'link'))
  options.push(actionOption(labels.copyId, 'copy-id', 'copy'))

  return options
}
