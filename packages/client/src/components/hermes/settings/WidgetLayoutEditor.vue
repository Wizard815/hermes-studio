<script setup lang="ts">
import { computed } from 'vue'
import { NButton, NInput, NInputNumber, NSelect, NSwitch } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import {
  addPiece, ALIGNS, FEED_LIST, bindingChoices, CONTAINER_TYPES, LAYOUT_ACTIONS, LIST_SOURCES, movePiece, NODE_COLORS, NODE_TYPES,
  pieceAt, removePiece, setPiece, TEXT_SIZES,
  type CustomLayout, type LayoutAction, type LayoutActionKind, type LayoutNode, type NodeType,
} from '../../../../../shared/widget-layout'
import { WIDGET_ICONS } from '../../../../../shared/widgets'

/**
 * Edit a custom widget layout by hand (docs/widgets.md): pick a piece in the
 * outline or the sketch, change its fields, add, move or remove pieces, and
 * keep the widget's counters and lists. Studio checks the result on save.
 */
const props = defineProps<{ modelValue: CustomLayout; selected: string; feeds?: string[]; ha?: boolean; haActions?: string[]; links?: Array<{ name: string; about: string }> }>()
const emit = defineEmits<{ 'update:modelValue': [value: CustomLayout]; 'update:selected': [id: string] }>()
const { t } = useI18n()

const custom = computed(() => props.modelValue)
const piece = computed<LayoutNode | null>(() => pieceAt(custom.value.layout, props.selected) || null)
const isContainer = computed(() => !!piece.value && CONTAINER_TYPES.includes(piece.value.type))
const hasText = computed(() => !!piece.value && ['text', 'chip', 'button', 'timer'].includes(piece.value.type))

const counterNames = computed(() => Object.keys(custom.value.counters))
const listNames = computed(() => Object.keys(custom.value.lists))

const none = computed(() => ({ value: '', label: t('widgets.pieces.none') }))
const typeOptions = computed(() => NODE_TYPES.map(type => ({ value: type, label: t(`widgets.types.${type}`) })))
const colorOptions = computed(() => [none.value, ...Object.keys(NODE_COLORS).map(color => ({ value: color, label: color }))])
const sizeOptions = computed(() => [none.value, ...TEXT_SIZES.map(size => ({ value: size, label: size }))])
const alignOptions = computed(() => [none.value, ...ALIGNS.map(align => ({ value: align, label: t(`widgets.aligns.${align}`) }))])
const iconOptions = WIDGET_ICONS.map(icon => ({ value: icon, label: icon }))
const sourceOptions = computed(() => {
  const names = [...listNames.value, 'today', 'tasks', 'approvals']
  // A feed's own list (feed.argos_schedule.models) can be typed in; keep the current one listed.
  const current = piece.value?.type === 'list' && piece.value.source && FEED_LIST.test(piece.value.source) ? [piece.value.source] : []
  return [...names, ...current, ...(props.feeds || []).map(feed => `feed.${feed}.`).filter(f => !current.some(c => c.startsWith(f)))]
    .map(name => ({ value: name, label: name }))
})
const isFeedList = computed(() => piece.value?.type === 'list' && !!piece.value.source && FEED_LIST.test(piece.value.source))
const actionOptions = computed(() => [
  ...(piece.value?.type === 'button' ? [] : [{ value: '', label: t('widgets.pieces.tapNone') }]),
  ...LAYOUT_ACTIONS
    .filter(kind => !kind.startsWith('counter.') || counterNames.value.length)
    .filter(kind => !kind.startsWith('list.') || listNames.value.length)
    .filter(kind => kind !== 'ha' || props.ha)
    .filter(kind => kind !== 'link' || props.links?.length)
    .map(kind => ({ value: kind, label: t(`widgets.actions.${kind.replace('.', '_')}`) })),
])
const valueOptions = computed(() => bindingChoices(custom.value, props.feeds || [], props.ha).map(value => ({ value, label: value })))
const counterOptions = computed(() => counterNames.value.map(name => ({ value: name, label: name })))
const listOptions = computed(() => listNames.value.map(name => ({ value: name, label: name })))
const linkOptions = computed(() => (props.links || []).map(link => ({ value: link.name, label: `${link.name} · ${link.about}` })))
const haOptions = computed(() => (props.haActions || []).map(service => ({ value: service, label: service })))
const listSourceOptions = computed(() => LIST_SOURCES.map(source => ({ value: source, label: t(`widgets.sources.${source === 'vikunja' ? 'allglance' : 'studio'}`) })))

/** The outline: every piece with its depth, in drawing order. */
const outline = computed(() => {
  const rows: Array<{ id: string; depth: number; label: string }> = []
  const walk = (node: LayoutNode, id: string, depth: number) => {
    const words = node.text || node.source || node.icon || node.value || node.values || ''
    rows.push({ id, depth, label: `${t(`widgets.types.${node.type}`)}${words ? ` · ${words.slice(0, 32)}` : ''}` })
    node.children?.forEach((kid, i) => walk(kid, `${id}.${i}`, depth + 1))
  }
  walk(custom.value.layout, '0', 0)
  return rows
})

function set(fields: Partial<LayoutNode>) {
  emit('update:modelValue', setPiece(custom.value, props.selected, fields))
}

function setNumber(key: 'gap' | 'pad' | 'lines' | 'limit', value: number | null) {
  set({ [key]: value === null ? undefined : value })
}

function add(type: NodeType) {
  const { custom: next, id } = addPiece(custom.value, props.selected, type)
  if (!id) return
  emit('update:modelValue', next)
  emit('update:selected', id)
}

function move(by: -1 | 1) {
  const { custom: next, id } = movePiece(custom.value, props.selected, by)
  emit('update:modelValue', next)
  emit('update:selected', id)
}

function remove() {
  const parent = props.selected.split('.').slice(0, -1).join('.')
  if (!parent) return
  emit('update:modelValue', removePiece(custom.value, props.selected))
  emit('update:selected', parent)
}

function insertValue(value: string) {
  set({ text: `${piece.value?.text || ''}${piece.value?.text ? ' ' : ''}${value}` })
}

function setAction(kind: LayoutActionKind | '') {
  if (!kind) { set({ action: undefined }); return }
  const action: LayoutAction = { do: kind }
  if (kind.startsWith('counter.')) action.counter = counterNames.value[0]
  if (kind.startsWith('list.')) action.list = listNames.value[0]
  if (kind === 'open') action.path = '/hermes/chat'
  if (kind === 'link') action.link = props.links?.[0]?.name || ''
  if (kind === 'chat') action.text = piece.value?.text || ''
  if (kind === 'ha') { action.service = props.haActions?.[0] || 'scene.turn_on'; action.entity = 'scene.' }
  set({ action })
}

function setActionField(key: keyof LayoutAction, value: string | undefined) {
  if (!piece.value?.action) return
  set({ action: { ...piece.value.action, [key]: value } })
}

// --- counters and lists -----------------------------------------------------------

const NAME = /^[a-z][a-z0-9_]{0,23}$/

function freeName(base: string, taken: string[]) {
  for (let i = 1; ; i++) if (!taken.includes(`${base}${i}`)) return `${base}${i}`
}

function update(change: (copy: CustomLayout) => void) {
  const copy: CustomLayout = JSON.parse(JSON.stringify(custom.value))
  change(copy)
  emit('update:modelValue', copy)
}

function addCounter() {
  if (counterNames.value.length >= 8) return
  update(copy => { copy.counters[freeName('count', counterNames.value)] = { goal: 8, daily: true } })
}

function addList() {
  if (listNames.value.length >= 4) return
  update(copy => { copy.lists[freeName('list', listNames.value)] = { source: 'studio', project: '' } })
}

/** Rename a counter or list, and the pieces that use it. Bad names are ignored until they are valid. */
function rename(kind: 'counters' | 'lists', from: string, to: string) {
  const name = to.trim().toLowerCase()
  if (!NAME.test(name) || name === from || name in custom.value[kind] || ['today', 'tasks', 'approvals'].includes(name)) return
  update(copy => {
    const entries = Object.entries(copy[kind] as Record<string, unknown>).map(([key, value]) => [key === from ? name : key, value])
    ;(copy as any)[kind] = Object.fromEntries(entries)
    const root = kind === 'counters' ? 'counter' : 'list'
    const walk = (node: LayoutNode) => {
      for (const key of ['text', 'value', 'max', 'values', 'to'] as const) {
        if (node[key]) node[key] = node[key]!.split(`${root}.${from}`).join(`${root}.${name}`)
        if (kind === 'counters' && node[key]) node[key] = node[key]!.split(`goal.${from}`).join(`goal.${name}`)
      }
      if (kind === 'lists' && node.source === from) node.source = name
      if (node.action?.counter === from && kind === 'counters') node.action.counter = name
      if (node.action?.list === from && kind === 'lists') node.action.list = name
      node.children?.forEach(walk)
    }
    walk(copy.layout)
  })
}

function dropName(kind: 'counters' | 'lists', name: string) {
  update(copy => { delete (copy[kind] as Record<string, unknown>)[name] })
}
</script>

<template>
  <div class="wle" data-testid="widgets-layout-editor">
    <div class="wle__outline">
      <h6 class="wle__head">{{ t('widgets.pieces.title') }}</h6>
      <ul class="wle__tree" role="listbox" :aria-label="t('widgets.pieces.title')">
        <li v-for="row in outline" :key="row.id">
          <button
            type="button"
            class="wle__node"
            role="option"
            :aria-selected="row.id === selected"
            :class="{ 'wle__node--on': row.id === selected }"
            :style="{ paddingInlineStart: `${8 + row.depth * 14}px` }"
            :data-testid="`widgets-piece-${row.id}`"
            @click="emit('update:selected', row.id)"
          >{{ row.label }}</button>
        </li>
      </ul>
      <div class="wle__tools">
        <NSelect
          size="small" :value="null" :options="typeOptions" :placeholder="t('widgets.pieces.add')"
          :aria-label="t('widgets.pieces.add')" data-testid="widgets-piece-add" @update:value="add"
        />
        <NButton size="small" quaternary :disabled="selected === '0'" :aria-label="t('widgets.pieces.up')" @click="move(-1)">↑</NButton>
        <NButton size="small" quaternary :disabled="selected === '0'" :aria-label="t('widgets.pieces.down')" @click="move(1)">↓</NButton>
        <NButton size="small" quaternary :disabled="selected === '0'" data-testid="widgets-piece-remove" @click="remove">{{ t('widgets.pieces.remove') }}</NButton>
      </div>
      <p class="section-hint">{{ t('widgets.pieces.hint') }}</p>
    </div>

    <div v-if="piece" class="wle__fields" data-testid="widgets-piece-fields">
      <h6 class="wle__head">{{ t(`widgets.types.${piece.type}`) }}</h6>
      <label v-if="hasText" class="wle__field">{{ t('widgets.pieces.text') }}
        <NInput :value="piece.text || ''" size="small" :maxlength="200" data-testid="widgets-piece-text" @update:value="text => set({ text })" />
      </label>
      <label v-if="hasText" class="wle__field">{{ t('widgets.pieces.insert') }}
        <NSelect size="small" :value="null" :options="valueOptions" :placeholder="t('widgets.pieces.insert')" filterable @update:value="insertValue" />
      </label>
      <label v-if="piece.type === 'icon'" class="wle__field">{{ t('widgets.fields.icon') }}
        <NSelect size="small" :value="piece.icon || 'star'" :options="iconOptions" @update:value="icon => set({ icon })" />
      </label>
      <template v-if="piece.type === 'progress'">
        <label class="wle__field">{{ t('widgets.pieces.value') }}
          <NSelect size="small" :value="piece.value || ''" :options="valueOptions.map(o => ({ value: o.value.replace(/^\{\{|\}\}$/g, '').split('|')[0], label: o.label }))" filterable tag @update:value="value => set({ value })" />
        </label>
        <label class="wle__field">{{ t('widgets.pieces.max') }}
          <NSelect size="small" :value="piece.max || '100'" :options="valueOptions.map(o => ({ value: o.value.replace(/^\{\{|\}\}$/g, '').split('|')[0], label: o.label }))" filterable tag @update:value="max => set({ max })" />
        </label>
      </template>
      <label v-if="piece.type === 'spark'" class="wle__field">{{ t('widgets.pieces.values') }}
        <NInput :value="piece.values || ''" size="small" :maxlength="80" placeholder="history.argos.pcs.0.gpus.0.util" @update:value="values => set({ values })" />
      </label>
      <label v-if="piece.type === 'timer'" class="wle__field">{{ t('widgets.pieces.to') }}
        <NInput :value="piece.to || ''" size="small" :maxlength="80" placeholder="next.at" @update:value="to => set({ to })" />
      </label>
      <template v-if="piece.type === 'list'">
        <label class="wle__field">{{ t('widgets.pieces.source') }}
          <NSelect size="small" :value="piece.source" :options="sourceOptions" filterable tag data-testid="widgets-piece-source" @update:value="source => set({ source })" />
        </label>
        <label v-if="isFeedList" class="wle__field">{{ t('widgets.pieces.item') }}
          <NInput :value="piece.item || ''" size="small" :maxlength="200" placeholder="{{item.id}} · {{item.busy}} busy" data-testid="widgets-piece-item" @update:value="item => set({ item })" />
        </label>
        <label class="wle__field">{{ t('widgets.pieces.limit') }}
          <NInputNumber size="small" :value="piece.limit ?? 4" :min="1" :max="8" @update:value="value => setNumber('limit', value)" />
        </label>
      </template>
      <label v-if="['text', 'chip', 'icon', 'button', 'timer'].includes(piece.type)" class="wle__field">{{ t('widgets.pieces.size') }}
        <NSelect size="small" :value="piece.size || ''" :options="sizeOptions" @update:value="size => set({ size: size || undefined })" />
      </label>
      <label v-if="piece.type !== 'spacer'" class="wle__field">{{ t('widgets.pieces.color') }}
        <NSelect size="small" :value="piece.color || ''" :options="colorOptions" @update:value="color => set({ color: color || undefined })" />
      </label>
      <label v-if="isContainer || piece.type === 'chip' || piece.type === 'button'" class="wle__field">{{ t('widgets.pieces.bg') }}
        <NSelect size="small" :value="piece.bg || ''" :options="colorOptions" @update:value="bg => set({ bg: bg || undefined })" />
      </label>
      <label v-if="isContainer || piece.type === 'text'" class="wle__field">{{ t('widgets.pieces.align') }}
        <NSelect size="small" :value="piece.align || ''" :options="alignOptions" @update:value="align => set({ align: align || undefined })" />
      </label>
      <template v-if="isContainer">
        <label class="wle__field">{{ t('widgets.pieces.gap') }}
          <NInputNumber size="small" :value="piece.gap ?? 0" :min="0" :max="24" @update:value="value => setNumber('gap', value)" />
        </label>
        <label class="wle__field">{{ t('widgets.pieces.pad') }}
          <NInputNumber size="small" :value="piece.pad ?? 0" :min="0" :max="24" @update:value="value => setNumber('pad', value)" />
        </label>
      </template>
      <template v-if="piece.type === 'text' || piece.type === 'chip'">
        <label class="wle__field">{{ t('widgets.pieces.lines') }}
          <NInputNumber size="small" :value="piece.lines ?? 2" :min="1" :max="6" @update:value="value => setNumber('lines', value)" />
        </label>
        <label class="wle__field wle__field--inline">
          <NSwitch size="small" :value="!!piece.bold" @update:value="bold => set({ bold: bold || undefined })" /> {{ t('widgets.pieces.bold') }}
        </label>
      </template>
      <template v-if="piece.type !== 'list' && piece.type !== 'spacer' && piece.type !== 'divider'">
        <label class="wle__field">{{ t('widgets.pieces.tap') }}
          <NSelect size="small" :value="piece.action?.do || ''" :options="actionOptions" data-testid="widgets-piece-action" @update:value="setAction" />
        </label>
        <label v-if="piece.action?.counter !== undefined" class="wle__field">{{ t('widgets.pieces.counter') }}
          <NSelect size="small" :value="piece.action.counter" :options="counterOptions" @update:value="value => setActionField('counter', value)" />
        </label>
        <label v-if="piece.action?.list !== undefined" class="wle__field">{{ t('widgets.pieces.list') }}
          <NSelect size="small" :value="piece.action.list" :options="listOptions" @update:value="value => setActionField('list', value)" />
        </label>
        <label v-if="piece.action?.do === 'open'" class="wle__field">{{ t('widgets.pieces.path') }}
          <NInput :value="piece.action.path || ''" size="small" :maxlength="120" placeholder="/hermes/chat" @update:value="value => setActionField('path', value)" />
        </label>
        <template v-if="piece.action?.do === 'link'">
          <label class="wle__field">{{ t('widgets.pieces.link') }}
            <NSelect size="small" :value="piece.action.link" :options="linkOptions" data-testid="widgets-piece-link" @update:value="value => setActionField('link', value)" />
          </label>
          <label class="wle__field">{{ t('widgets.pieces.linkPath') }}
            <NInput :value="piece.action.path || ''" size="small" :maxlength="120" placeholder="/calendar" @update:value="value => setActionField('path', value || undefined)" />
          </label>
        </template>
        <label v-if="piece.action?.do === 'chat'" class="wle__field">{{ t('widgets.pieces.chatText') }}
          <NInput :value="piece.action.text || ''" size="small" :maxlength="200" @update:value="value => setActionField('text', value)" />
        </label>
        <template v-if="piece.action?.do === 'ha'">
          <label class="wle__field">{{ t('widgets.pieces.service') }}
            <NSelect size="small" :value="piece.action.service" :options="haOptions" @update:value="value => setActionField('service', value)" />
          </label>
          <label class="wle__field">{{ t('widgets.pieces.entity') }}
            <NInput :value="piece.action.entity || ''" size="small" :maxlength="100" placeholder="scene.movie" @update:value="value => setActionField('entity', value)" />
          </label>
        </template>
      </template>
    </div>

    <div class="wle__owned">
      <h6 class="wle__head">{{ t('widgets.pieces.counters') }}</h6>
      <div v-for="(counter, name) in custom.counters" :key="`c-${name}`" class="wle__owned-row">
        <NInput size="small" :value="String(name)" :aria-label="t('widgets.pieces.name')" :maxlength="24" class="wle__name" @change="value => rename('counters', String(name), value)" />
        <label class="wle__mini">{{ t('widgets.fields.goal') }}
          <NInputNumber size="small" :value="counter.goal" :min="0" :max="9999" @update:value="value => update(copy => { copy.counters[name].goal = value ?? 0 })" />
        </label>
        <label class="wle__mini wle__field--inline">
          <NSwitch size="small" :value="counter.daily" @update:value="value => update(copy => { copy.counters[name].daily = value })" /> {{ t('widgets.fields.daily') }}
        </label>
        <NButton size="small" quaternary @click="dropName('counters', String(name))">{{ t('widgets.pieces.removeItem') }}</NButton>
      </div>
      <NButton size="small" quaternary :disabled="counterNames.length >= 8" data-testid="widgets-add-counter" @click="addCounter">+ {{ t('widgets.pieces.addCounter') }}</NButton>

      <h6 class="wle__head">{{ t('widgets.pieces.lists') }}</h6>
      <div v-for="(list, name) in custom.lists" :key="`l-${name}`" class="wle__owned-row">
        <NInput size="small" :value="String(name)" :aria-label="t('widgets.pieces.name')" :maxlength="24" class="wle__name" @change="value => rename('lists', String(name), value)" />
        <label class="wle__mini">{{ t('widgets.fields.source') }}
          <NSelect size="small" :value="list.source" :options="listSourceOptions" @update:value="value => update(copy => { copy.lists[name].source = value })" />
        </label>
        <label v-if="list.source === 'vikunja'" class="wle__mini">{{ t('widgets.fields.project') }}
          <NInput size="small" :value="list.project" :maxlength="60" placeholder="Groceries" @update:value="value => update(copy => { copy.lists[name].project = value })" />
        </label>
        <NButton size="small" quaternary @click="dropName('lists', String(name))">{{ t('widgets.pieces.removeItem') }}</NButton>
      </div>
      <NButton size="small" quaternary :disabled="listNames.length >= 4" data-testid="widgets-add-list" @click="addList">+ {{ t('widgets.pieces.addList') }}</NButton>
    </div>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.wle {
  display: grid;
  grid-column: 1 / -1;
  grid-template-columns: minmax(200px, 1fr) minmax(220px, 1.2fr);
  gap: 14px;

  @media (max-width: 640px) { grid-template-columns: 1fr; }
}

.wle__owned { grid-column: 1 / -1; }

.wle__head {
  margin: 4px 0 6px;
  color: $text-primary;
  font-size: 13px;
  font-weight: 600;
}

.wle__tree {
  max-height: 280px;
  margin: 0 0 8px;
  padding: 0;
  overflow: auto;
  list-style: none;
  border: 1px solid $border-color;
  border-radius: 8px;
}

.wle__node {
  display: block;
  width: 100%;
  min-height: 32px;
  padding: 4px 8px;
  overflow: hidden;
  color: $text-primary;
  font: inherit;
  font-size: 13px;
  text-align: start;
  text-overflow: ellipsis;
  white-space: nowrap;
  background: transparent;
  border: 0;
  cursor: pointer;

  &:focus-visible { outline: 2px solid $accent-primary; outline-offset: -2px; }
}

.wle__node--on { font-weight: 700; box-shadow: inset 3px 0 0 $accent-primary; }

.wle__tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;

  :deep(.n-base-selection) { min-width: 140px; }
}

.wle__fields {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  align-content: start;
  gap: 8px;

  .wle__head { grid-column: 1 / -1; }
}

.wle__field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  color: $text-secondary;
  font-size: 12px;
}

.wle__field--inline { flex-direction: row; align-items: center; gap: 6px; }

.wle__owned-row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 8px;
  margin-bottom: 6px;
}

.wle__name { width: 140px; }

.wle__mini {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 110px;
  color: $text-secondary;
  font-size: 12px;
}
</style>
