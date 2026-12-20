<script setup lang="ts">
import { computed } from 'vue'
import { NODE_COLORS, TEXT_SIZE_SP, type RenderedNode } from '../../../../../shared/widget-layout'

/**
 * One piece of a custom widget layout, drawn roughly as the phone draws it
 * (docs/widgets.md). Taps do nothing here; the phone sends them to Studio.
 */
defineOptions({ name: 'WidgetLayoutPreview' })
const props = defineProps<{ node: RenderedNode; inRow?: boolean; selected?: string; pickable?: boolean }>()
const emit = defineEmits<{ select: [id: string] }>()

function pick(event: Event) {
  if (!props.pickable) return
  event.stopPropagation()
  emit('select', props.node.id)
}

const ICON_GLYPHS: Record<string, string> = {
  calendar: '📅', drop: '💧', bag: '🛍️', clock: '⏰', check: '✅', star: '⭐',
  note: '📝', bolt: '⚡', home: '🏠', heart: '❤️', pill: '💊', dumbbell: '🏋️',
}

/** Colours are named the Android way (#AARRGGBB, e.g. glass #33ffffff); CSS reads 8 digits as #RRGGBBAA. */
function cssColor(hex: string): string {
  if (!/^#[0-9a-f]{8}$/i.test(hex)) return hex
  const byte = (at: number) => parseInt(hex.slice(at, at + 2), 16)
  return `rgba(${byte(3)}, ${byte(5)}, ${byte(7)}, ${(byte(1) / 255).toFixed(2)})`
}

const style = computed(() => {
  const n = props.node
  const vars: Record<string, string> = {}
  if (n.color) vars['--node-ink'] = cssColor(NODE_COLORS[n.color])
  if (n.bg) vars['--node-fill'] = cssColor(NODE_COLORS[n.bg])
  const size = n.size ? TEXT_SIZE_SP[n.size] : n.type === 'icon' ? 19 : n.type === 'button' ? 15 : n.type === 'chip' ? 13 : 15
  vars['--node-size'] = `${size}px`
  vars['--node-gap'] = `${n.gap ?? 0}px`
  vars['--node-pad'] = `${n.pad ?? (n.bg ? 8 : 0)}px`
  vars['--node-lines'] = String(n.lines || 2)
  return vars
})

const fill = computed(() => props.inRow && props.node.type !== 'icon' && props.node.type !== 'chip' && props.node.type !== 'button' && props.node.type !== 'spacer' && props.node.type !== 'divider')

const sparkPath = computed(() => {
  const points = props.node.points || []
  if (!points.length) return ''
  const low = Math.min(...points)
  const high = Math.max(...points)
  const span = high - low || 1
  return points.map((p, i) => `${i ? 'L' : 'M'}${(i / Math.max(1, points.length - 1)) * 100},${high === low ? 15 : 28 - ((p - low) / span) * 26}`).join(' ')
})

const timerText = computed(() => {
  const at = props.node.at || 0
  const minutes = Math.max(0, Math.round((at - Date.now()) / 60_000))
  const words = !at ? '—' : minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:00`
  return [props.node.text, words].filter(Boolean).join(' ')
})
</script>

<template>
  <div
    class="wl"
    :class="[`wl--${node.type}`, `wl--align-${node.align || 'start'}`, { 'wl--fill': fill, 'wl--bg': node.bg, 'wl--ink': node.color, 'wl--bold': node.bold, 'wl--tap': node.tap, 'wl--picked': pickable && selected === node.id, 'wl--pickable': pickable }]"
    :style="style"
    :data-node="node.id"
    @click="pick"
  >
    <template v-if="node.type === 'column' || node.type === 'row' || node.type === 'stack'">
      <WidgetLayoutPreview
        v-for="kid in node.children || []" :key="kid.id" :node="kid" :in-row="node.type === 'row'"
        :selected="selected" :pickable="pickable" @select="id => emit('select', id)"
      />
    </template>
    <span v-else-if="node.type === 'icon'" class="wl__text">{{ ICON_GLYPHS[node.icon || ''] || '⭐' }}</span>
    <span v-else-if="node.type === 'text' || node.type === 'chip' || node.type === 'button'" class="wl__text">{{ node.text }}</span>
    <span v-else-if="node.type === 'timer'" class="wl__text">{{ timerText }}</span>
    <span v-else-if="node.type === 'progress'" class="wl__bar" role="img" :aria-label="`${Math.round((node.progress || 0) / 10)}%`">
      <span class="wl__bar-fill" :style="{ width: `${(node.progress || 0) / 10}%` }" />
    </span>
    <svg v-else-if="node.type === 'spark'" class="wl__spark" viewBox="0 0 100 30" preserveAspectRatio="none" role="img" :aria-label="String(node.points?.at(-1) ?? '')">
      <path :d="sparkPath" />
    </svg>
    <ul v-else-if="node.type === 'list'" class="wl__list">
      <li v-for="item in node.items || []" :key="item.id">
        {{ node.checkable ? (item.done ? '☑' : '☐') : '•' }} {{ item.title }}<template v-if="item.sub"> · {{ item.sub }}</template>
      </li>
    </ul>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.wl {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: var(--node-gap);
  padding: var(--node-pad);
  font-size: var(--node-size);
  border-radius: 14px;
}

.wl--row { flex-direction: row; align-items: flex-start; }
.wl--pickable { cursor: pointer; }
.wl--picked { outline: 2px dashed $accent-primary; outline-offset: 1px; }
.wl--stack { display: grid; }
.wl--stack > * { grid-area: 1 / 1; }
.wl--fill { flex: 1 1 0; }
.wl--row.wl--align-center { align-items: center; }
.wl--row.wl--align-end { align-items: flex-end; }
.wl--column.wl--align-center { align-items: center; }
.wl--column.wl--align-end { align-items: flex-end; }
.wl--text.wl--align-center { text-align: center; }
.wl--text.wl--align-end { text-align: end; }
.wl--bold { font-weight: 700; }
.wl--ink {
  color: var(--node-ink);
}

.wl--bg {
  /* theme-exception: preview -- Layout backgrounds are the exact named colours the phone draws. */
  background: var(--node-fill);
}

.wl__text {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: var(--node-lines);
}

.wl--chip, .wl--button {
  align-self: flex-start;
  padding: 3px 10px;
  border-radius: 999px;
}

.wl--chip:not(.wl--bg) {
  /* theme-exception: preview -- A chip with no colour is the phone's see-through glass pill. */
  background: rgba(255, 255, 255, 0.2);
}

.wl--button {
  min-height: 32px;
  justify-content: center;
  padding: 4px 14px;
  font-weight: 700;
}

.wl--button:not(.wl--bg) {
  /* theme-exception: preview -- A button with no colour is white on the phone, like its + buttons. */
  background: #fff;
}

.wl--button:not(.wl--bg):not(.wl--ink) {
  /* theme-exception: preview -- The phone's default button text colour. */
  color: #1e3a78;
}

.wl--spacer { flex: 1 1 0; }

.wl--divider {
  align-self: stretch;
  min-height: 1px;
  /* theme-exception: preview -- The phone's divider line on a widget colour. */
  background: rgba(255, 255, 255, 0.25);
}

.wl__bar {
  display: block;
  height: 8px;
  overflow: hidden;
  border-radius: 4px;
  /* theme-exception: preview -- The empty part of the phone's progress bar. */
  background: rgba(255, 255, 255, 0.3);
}

.wl__bar-fill {
  display: block;
  height: 100%;
  /* theme-exception: preview -- The bar takes the piece's own colour, white by default, as on the phone. */
  background: var(--node-ink, #fff);
}

.wl__spark {
  width: 100%;
  height: 32px;

  path {
    fill: none;
    stroke: var(--node-ink, currentColor);
    stroke-width: 2;
    vector-effect: non-scaling-stroke;
  }
}

.wl__list {
  margin: 0;
  padding: 4px 10px;
  list-style: none;
  border-radius: 12px;
  /* theme-exception: preview -- The phone's light card behind list items. */
  background: rgba(255, 255, 255, 0.15);

  li { padding: 3px 0; }
}
</style>
