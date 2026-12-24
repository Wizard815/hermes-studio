<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { PINS_MESSAGE, PREVIEW_MESSAGE, previewDocument, type PinClick, type PinDot, type PreviewRuntime } from '../../../../../shared/artifact-preview'
import { hasDiagram, paperDocument } from '../../../../../shared/artifact-paper'
import { isPaper } from '../../../../../shared/artifacts'
import { sanitizeWidgetDraft, WIDGET_COLORS, type WidgetDraft } from '../../../../../shared/widgets'
import { applyFilter, fillNumber, pieceAt, readPath, sketchNode, type CustomLayout, type LayoutNode, type RenderedNode } from '../../../../../shared/widget-layout'
import WidgetLayoutPreview from '../settings/WidgetLayoutPreview.vue'
import type { ArtifactPreview } from '@/api/studio/artifacts'

/**
 * One artifact drawn (docs/artifacts.md). React runs in a sealed frame:
 * sandbox="allow-scripts" without same-origin, its own CSP, React inline.
 * Documents, diagrams and slides use the same frame; they hold text, no code.
 * A widget is drawn the way the settings page sketches it, never run.
 * In pin mode a click reports where it was and what was under it (pin);
 * with pickable, a click on a widget piece picks it for the hand editor.
 */
const props = defineProps<{ preview: ArtifactPreview; title: string; width?: number; pinMode?: boolean; pins?: PinDot[]; pickable?: boolean; selected?: string }>()
const emit = defineEmits<{ drawn: [ok: boolean, error: string]; pin: [click: PinClick]; select: [id: string] }>()
const { t } = useI18n()

const frame = ref<HTMLIFrameElement | null>(null)
const runtime = ref<PreviewRuntime | null>(null)
/** Mermaid's code, only for a page that holds a diagram; null until it is loaded. */
const mermaid = ref<string | null>(null)
const nonce = ref('')
const status = ref<'drawing' | 'ok' | 'error'>('drawing')
const error = ref('')

const paper = computed(() => isPaper(props.preview.stack))
const framed = computed(() => props.preview.stack === 'react' || paper.value)
// Text may open its links in a new tab. Code gets scripts and nothing else.
const sandbox = computed(() => paper.value ? 'allow-scripts allow-popups allow-popups-to-escape-sandbox' : 'allow-scripts')

watch(() => props.preview, async ({ stack, compiled }) => {
  if (stack === 'react') runtime.value ??= (await import('./runtime')).runtime
  else if (isPaper(stack) && hasDiagram(compiled)) mermaid.value ??= (await import('./runtime-mermaid')).default
}, { immediate: true })

const srcdoc = computed(() => {
  const { stack, compiled } = props.preview
  if (isPaper(stack)) {
    if (!compiled || (hasDiagram(compiled) && mermaid.value === null)) return ''
    return paperDocument(stack, compiled, mermaid.value ?? '', nonce.value, { title: props.title })
  }
  if (stack !== 'react' || !props.preview.compiled || !runtime.value) return ''
  return previewDocument(props.preview.compiled, props.preview.data, runtime.value, nonce.value)
})

watch(() => [props.preview, runtime.value, mermaid.value], () => {
  nonce.value = Math.random().toString(36).slice(2)
  status.value = 'drawing'
  error.value = ''
}, { immediate: true })

/** Tells the frame whether pin mode is on and which pins to draw. */
function sendPins() {
  const win = frame.value?.contentWindow
  if (!win || status.value === 'drawing') return
  // The frame has no origin of its own (sandboxed), so '*' is the only target; nothing secret is sent.
  win.postMessage({ type: PINS_MESSAGE, nonce: nonce.value, mode: !!props.pinMode, pins: (props.pins || []).map(p => ({ ...p })) }, '*')
}
watch(() => [props.pinMode, props.pins], sendPins, { deep: true })

function onMessage(event: MessageEvent) {
  const message = event.data as { type?: string; kind?: string; nonce?: string; ok?: boolean; error?: string; x?: number; y?: number; target?: string; slide?: number }
  if (!frame.value || event.source !== frame.value.contentWindow) return
  if (message?.type !== PREVIEW_MESSAGE || message.nonce !== nonce.value) return
  if (message.kind === 'pin') {
    if (props.pinMode) emit('pin', { x: Number(message.x) || 0, y: Number(message.y) || 0, target: String(message.target || '').slice(0, 200), slide: Math.round(Number(message.slide)) || undefined })
    return
  }
  if (status.value !== 'drawing') return
  status.value = message.ok ? 'ok' : 'error'
  error.value = String(message.error || '')
  emit('drawn', !!message.ok, error.value)
  sendPins()
}
onMounted(() => window.addEventListener('message', onMessage))
onBeforeUnmount(() => window.removeEventListener('message', onMessage))

const widget = computed<WidgetDraft | null>(() => {
  if (props.preview.stack !== 'widget' || !props.preview.compiled) return null
  try { return sanitizeWidgetDraft(JSON.parse(props.preview.compiled)) } catch { return null }
})
/**
 * The sketch with sample values: counters half way to their goal, and every
 * {{binding}} the artifact's data (or the type's sample) has, filled in.
 * Bindings with no sample stay as written.
 */
function sampleData(custom: CustomLayout): Record<string, unknown> {
  const data = (props.preview.data && typeof props.preview.data === 'object' ? { ...props.preview.data as Record<string, unknown> } : {})
  const counter: Record<string, number> = {}
  const goal: Record<string, number> = {}
  for (const [name, c] of Object.entries(custom.counters)) { goal[name] = c.goal; counter[name] = c.goal ? Math.round(c.goal / 2) : 3 }
  return { ...data, counter: { ...counter, ...(data.counter as object) }, goal: { ...goal, ...(data.goal as object) }, now: { at: Date.now() } }
}

function fillSketch(node: RenderedNode, source: LayoutNode, data: Record<string, unknown>): RenderedNode {
  const ctx = { now: Date.now() }
  const fill = (text: string) => text.replace(/\{\{\s*([a-z][a-z0-9_]*(?:\.[A-Za-z0-9_-]+){0,8})\s*(?:\|\s*([a-z]+))?\s*\}\}/g, (whole, path: string, filter?: string) => {
    const value = readPath(data, path)
    return value === undefined ? whole : applyFilter(value, filter, ctx)
  })
  const out: RenderedNode = { ...node }
  if (out.text) out.text = fill(out.text)
  if (source.type === 'progress') {
    const max = fillNumber(source.max, data)
    const value = fillNumber(source.value, data)
    if (max > 0 && value >= 0) out.progress = Math.round(Math.min(1, value / max) * 1000)
  }
  if (out.items) out.items = out.items.map(item => ({ ...item, title: fill(item.title) }))
  if (node.children && source.children) out.children = node.children.map((kid, i) => fillSketch(kid, source.children![i], data))
  return out
}

const widgetNode = computed(() => {
  const custom = widget.value?.custom
  return custom ? fillSketch(sketchNode(custom.layout), custom.layout, sampleData(custom)) : null
})
/** A click on the widget card: a pin (in % of the card) or a pick, with the piece under it in words. */
function onWidgetClick(event: MouseEvent) {
  if (!props.pinMode) return
  event.preventDefault()
  event.stopPropagation()
  const card = event.currentTarget as HTMLElement
  const box = card.getBoundingClientRect()
  const nodeId = (event.target as HTMLElement).closest?.('[data-node]')?.getAttribute('data-node') || ''
  const piece = nodeId && widget.value?.custom ? pieceAt(widget.value.custom.layout, nodeId) : null
  const words = piece ? (piece.text || piece.icon || piece.value || piece.source || '').replace(/\s+/g, ' ').trim().slice(0, 60) : ''
  const target = piece ? `${piece.type}${words ? ` "${words}"` : ''} (piece ${nodeId})` : 'the widget'
  const round = (n: number) => Math.round(Math.max(0, Math.min(100, n)) * 10) / 10
  emit('pin', { x: round((event.clientX - box.left) / box.width * 100), y: round((event.clientY - box.top) / box.height * 100), target })
}

const widgetStyle = computed(() => widget.value ? { '--widget-card': WIDGET_COLORS[widget.value.color] } : {})
</script>

<template>
  <div class="artifact-frame" data-testid="artifact-frame">
    <template v-if="framed">
      <p v-if="!preview.compiled" class="artifact-frame__note" role="status">{{ t('artifacts.notDrawn') }}</p>
      <iframe
        v-else-if="srcdoc"
        ref="frame"
        class="artifact-frame__page"
        :sandbox="sandbox"
        referrerpolicy="no-referrer"
        :style="width ? { maxWidth: `${width}px` } : undefined"
        :srcdoc="srcdoc"
        :title="t('artifacts.previewOf', { name: title })"
        data-testid="artifact-iframe"
      />
      <p class="artifact-frame__note" role="status" aria-live="polite" data-testid="artifact-draw-status">
        <template v-if="status === 'error'">{{ t('artifacts.drawError', { error }) }}</template>
        <template v-else-if="status === 'ok'">{{ t('artifacts.drawOk') }}</template>
      </p>
    </template>
    <template v-else>
      <div
        v-if="widgetNode"
        class="artifact-frame__widget"
        :class="{ 'is-pinning': pinMode }"
        :style="widgetStyle"
        data-testid="artifact-widget"
        @click.capture="onWidgetClick"
      >
        <WidgetLayoutPreview :node="widgetNode" :pickable="pickable && !pinMode" :selected="selected" @select="id => emit('select', id)" />
        <span
          v-for="pin in pins || []"
          :key="pin.n"
          class="artifact-frame__pin"
          :class="{ 'is-done': pin.done }"
          :style="{ left: `calc(${pin.x}% - 12px)`, top: `calc(${pin.y}% - 12px)` }"
          aria-hidden="true"
        >{{ pin.n }}</span>
      </div>
      <p v-else class="artifact-frame__note" role="status">{{ t('artifacts.notDrawn') }}</p>
      <p class="artifact-frame__note">{{ t('artifacts.widgetSketch') }}</p>
    </template>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.artifact-frame {
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: 1;
}

.artifact-frame__page {
  flex: 1;
  width: 100%;
  min-height: 420px;
  border: var(--border-width, 1px) solid $border-light;
  border-radius: var(--radius-component, 8px);
}

.artifact-frame__widget {
  position: relative;
  width: 320px;
  max-width: 100%;
  padding: 14px;
  border-radius: 22px;
  /* theme-exception: preview -- The card shows the exact colour the phone draws this widget in. */
  background: var(--widget-card);
  /* theme-exception: preview -- Widget text is always light on its dark preset colour, as on the phone. */
  color: #fff;
}

.artifact-frame__widget.is-pinning,
.artifact-frame__widget.is-pinning :deep(*) {
  cursor: crosshair;
}

.artifact-frame__pin {
  position: absolute;
  width: 24px;
  height: 24px;
  border-radius: 50% 50% 50% 0;
  background: var(--accent-primary);
  color: var(--text-on-accent);
  border: 2px solid $bg-card;
  font-size: 12px;
  font-weight: 700;
  line-height: 20px;
  text-align: center;
  pointer-events: none;

  &.is-done {
    background: $text-muted;
  }
}

.artifact-frame__note {
  margin: 0;
  font-size: 12px;
  color: $text-muted;
}
</style>
