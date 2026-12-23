<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { NButton, NInput, NInputNumber, NSelect, NSwitch, useDialog, useMessage } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import {
  createWidget, deleteWidget, fetchWidgets, makeWidget, previewWidgets, updateWidget,
} from '@/api/studio/widgets'
import {
  sanitizeWidgetDraft, WIDGET_COLORS, WIDGET_ICONS, WIDGET_KINDS, WIDGET_LIMITS, WIDGET_SOURCES,
  type PhoneWidget, type WidgetDraft, type WidgetIcon, type WidgetSpec, type WidgetTemplate,
} from '../../../../../shared/widgets'
import { pieceAt, sanitizeCustom, sketchNode, type CustomLayout } from '../../../../../shared/widget-layout'
import WidgetLayoutPreview from './WidgetLayoutPreview.vue'
import WidgetLayoutEditor from './WidgetLayoutEditor.vue'

/** Settings → Android app → Widgets (docs/widgets.md): a gallery of templates, "Describe your own", your widgets. */
const { t, locale } = useI18n()
const message = useMessage()
const dialog = useDialog()

const ICON_GLYPHS: Record<WidgetIcon, string> = {
  calendar: '📅', drop: '💧', bag: '🛍️', clock: '⏰', check: '✅', star: '⭐',
  note: '📝', bolt: '⚡', home: '🏠', heart: '❤️', pill: '💊', dumbbell: '🏋️',
}

const widgets = ref<WidgetSpec[]>([])
const templates = ref<WidgetTemplate[]>([])
const previews = ref<Record<string, PhoneWidget>>({})
const modelReady = ref(false)
const house = ref({ feeds: [] as string[], haEntities: false, haActions: [] as string[], links: [] as Array<{ name: string; about: string }> })
/** Custom layouts: edit by hand (pieces) or as JSON; the picked piece. */
const layoutMode = ref<'visual' | 'json'>('visual')
const picked = ref('0')
const loadError = ref(false)
const description = ref('')
const making = ref(false)
const makeError = ref('')
const saving = ref(false)
/** The widget being made or edited; null when the editor is closed. */
const editing = ref<{ id: string | null; draft: WidgetDraft } | null>(null)
/** Changing the open widget step by step: what was asked, and the versions before each change (for Undo). */
const change = ref('')
const changing = ref(false)
const changeError = ref('')
const asked = ref<string[]>([])
const versions = ref<WidgetDraft[]>([])

/** A plain copy. structuredClone throws on Vue's reactive proxies. */
function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function resetSteps() {
  change.value = ''
  changeError.value = ''
  asked.value = []
  versions.value = []
}

/** The custom layout as JSON text while it is edited; parsed into the draft when it is valid. */
const layoutText = ref('')
const layoutError = ref('')
const STARTER_LAYOUT: CustomLayout = {
  layout: { type: 'column', gap: 6, children: [{ type: 'text', text: '{{now.at|date}}', size: 's', color: 'muted' }, { type: 'text', text: 'Hello', size: 'l', bold: true }] },
  counters: {},
  lists: {},
}

function showLayout(draft: WidgetDraft | undefined) {
  layoutText.value = draft?.custom ? JSON.stringify(draft.custom, null, 2) : ''
  layoutError.value = ''
  if (!draft?.custom || !pieceAt(draft.custom.layout, picked.value)) picked.value = '0'
}

/** The hand editor works on the checked layout, so it never sees pieces the phone would drop. */
const handLayout = computed(() => (editing.value?.draft.kind === 'custom' ? sanitizeCustom(editing.value.draft.custom) : null))

function onHandEdit(next: CustomLayout) {
  if (!editing.value) return
  editing.value.draft.custom = next
  layoutText.value = JSON.stringify(next, null, 2)
  layoutError.value = ''
}

function onLayoutInput(text: string) {
  layoutText.value = text
  if (!editing.value) return
  try {
    editing.value.draft.custom = JSON.parse(text)
    layoutError.value = ''
  } catch (error) {
    layoutError.value = t('widgets.layout.bad', { error: error instanceof Error ? error.message : String(error) })
  }
}

watch(() => editing.value?.draft.kind, kind => {
  if (kind === 'custom' && editing.value && !editing.value.draft.custom) {
    editing.value.draft.custom = clone(STARTER_LAYOUT)
    showLayout(editing.value.draft)
  }
})

/** The layout being edited, drawn with bindings as written. */
const sketch = computed(() => {
  const draft = editing.value?.draft
  if (draft?.kind !== 'custom') return null
  const custom = sanitizeCustom(draft.custom)
  return custom ? sketchNode(custom.layout) : null
})

const kindOptions = computed(() => WIDGET_KINDS.map(kind => ({ value: kind, label: t(`widgets.kinds.${kind}`) })))
const colorOptions = computed(() => Object.keys(WIDGET_COLORS).map(color => ({ value: color, label: color })))
const iconOptions = computed(() => WIDGET_ICONS.map(icon => ({ value: icon, label: `${ICON_GLYPHS[icon]} ${icon}` })))
const sourceOptions = computed(() => WIDGET_SOURCES.map(source => ({ value: source, label: t(`widgets.sources.${source}`) })))

async function load() {
  try {
    const status = await fetchWidgets()
    widgets.value = status.widgets
    templates.value = status.templates
    modelReady.value = status.modelReady
    if (status.house) house.value = status.house
    loadError.value = false
    void loadPreviews()
  } catch {
    loadError.value = true
  }
}

async function loadPreviews() {
  try {
    const { widgets: shown } = await previewWidgets()
    previews.value = Object.fromEntries(shown.map(widget => [widget.id, widget]))
  } catch { /* the list still shows; previews are extra */ }
}

onMounted(load)

function swatch(color: string) {
  return { '--widget-bg': WIDGET_COLORS[color as keyof typeof WIDGET_COLORS] || WIDGET_COLORS.slate }
}

function pickTemplate(template: WidgetTemplate) {
  editing.value = { id: null, draft: clone(template.draft) }
  showLayout(editing.value.draft)
  resetSteps()
  makeError.value = ''
}

function edit(widget: WidgetSpec) {
  const { id, createdAt: _c, updatedAt: _u, ...draft } = widget
  editing.value = { id, draft: clone(draft) }
  showLayout(editing.value.draft)
  resetSteps()
}

async function make() {
  const text = description.value.trim()
  if (!text) return
  making.value = true
  makeError.value = ''
  try {
    // The box above always starts a new widget; the editor's Change box changes the open one.
    const { widget } = await makeWidget(text)
    editing.value = { id: null, draft: widget }
    showLayout(widget)
    resetSteps()
    asked.value = [text]
  } catch (error) {
    makeError.value = error instanceof Error ? error.message : t('widgets.actionFailed')
  } finally {
    making.value = false
  }
}

/** Ask the house model to change the open widget, keeping what you asked before. */
async function changeIt() {
  const text = change.value.trim()
  if (!text || !editing.value || changing.value) return
  changing.value = true
  changeError.value = ''
  try {
    const before = clone(editing.value.draft)
    const { widget } = await makeWidget(text, before, asked.value)
    versions.value = [...versions.value, before].slice(-20)
    asked.value = [...asked.value, text].slice(-20)
    editing.value = { id: editing.value.id, draft: widget }
    showLayout(widget)
    change.value = ''
  } catch (error) {
    changeError.value = error instanceof Error ? error.message : t('widgets.actionFailed')
  } finally {
    changing.value = false
  }
}

/** Back to the widget as it was before the last change. */
function undo() {
  const last = versions.value.at(-1)
  if (!last || !editing.value) return
  versions.value = versions.value.slice(0, -1)
  asked.value = asked.value.slice(0, -1)
  editing.value = { id: editing.value.id, draft: last }
  showLayout(last)
}

async function save() {
  if (!editing.value) return
  saving.value = true
  try {
    const draft = sanitizeWidgetDraft(editing.value.draft)
    if (editing.value.id) await updateWidget(editing.value.id, draft)
    else await createWidget(draft)
    editing.value = null
    description.value = ''
    resetSteps()
    message.success(t('widgets.saved'))
    await load()
  } catch (error) {
    message.error(error instanceof Error ? error.message : t('widgets.actionFailed'))
  } finally {
    saving.value = false
  }
}

function confirmRemove(widget: WidgetSpec) {
  dialog.warning({
    title: t('widgets.remove'),
    content: t('widgets.removeConfirm', { name: widget.title }),
    positiveText: t('widgets.remove'),
    negativeText: t('widgets.cancel'),
    onPositiveClick: async () => {
      try {
        await deleteWidget(widget.id)
        message.success(t('widgets.removed'))
        await load()
      } catch {
        message.error(t('widgets.actionFailed'))
      }
    },
  })
}

function clock(at: number) {
  return new Date(at).toLocaleTimeString(locale.value, { hour: 'numeric', minute: '2-digit' })
}

/** The big line of a widget, like the phone shows it. */
function headline(shown: PhoneWidget | undefined): string {
  const view = shown?.view
  if (!view) return ''
  switch (view.kind) {
    case 'counter': return view.goal ? t('widgets.view.of', { value: view.value, goal: view.goal }) : String(view.value)
    case 'list': return t('widgets.view.left', { n: view.left })
    case 'next': return view.allDay ? view.title : `${clock(view.at)} · ${view.title}`
    case 'countdown': return `${view.title} · ${t('widgets.view.at', { time: clock(view.at) })}`
    case 'note': return view.text
    case 'approvals': return t('widgets.view.waiting', { n: view.count })
    case 'custom': return t('widgets.layout.view')
    case 'empty': return view.text || t('widgets.view.nothing')
  }
  return ''
}
</script>

<template>
  <div class="widgets" data-testid="widgets-settings">
    <h4 class="sub-title">{{ t('widgets.title') }}</h4>
    <p class="section-hint">{{ t('widgets.intro') }}</p>
    <p v-if="loadError" class="widgets__error" role="alert">{{ t('widgets.loadFailed') }}</p>

    <h5 class="widgets__label">{{ t('widgets.templates') }}</h5>
    <ul class="widgets__gallery" data-testid="widgets-templates">
      <li v-for="template in templates" :key="template.id">
        <button type="button" class="widgets__tile" :style="swatch(template.draft.color)" :data-testid="`widgets-template-${template.id}`" @click="pickTemplate(template)">
          <span class="widgets__tile-title"><span aria-hidden="true">{{ ICON_GLYPHS[template.draft.icon] }}</span> {{ template.draft.title }}</span>
          <span class="widgets__tile-kind">{{ t(`widgets.kinds.${template.draft.kind}`) }}</span>
        </button>
        <span class="widgets__name">{{ template.name }}</span>
        <span v-if="template.needs" class="widgets__needs">{{ template.needs }}</span>
      </li>
    </ul>

    <div class="widgets__describe">
      <label for="widgets-describe" class="widgets__label">{{ t('widgets.describeLabel') }}</label>
      <div class="widgets__row">
        <NInput
          v-model:value="description" :input-props="{ id: 'widgets-describe' }" :placeholder="t('widgets.describePlaceholder')"
          :maxlength="600" :disabled="!modelReady" class="widgets__describe-input" data-testid="widgets-describe" @keydown.enter="make"
        />
        <NButton type="primary" :loading="making" :disabled="!modelReady || !description.trim()" data-testid="widgets-make" @click="make">{{ t('widgets.describe') }}</NButton>
      </div>
      <p v-if="!modelReady" class="section-hint">{{ t('widgets.noModel') }}</p>
      <p class="section-hint" role="status" aria-live="polite">
        <template v-if="making">{{ t('widgets.making') }}</template>
        <span v-else-if="makeError" class="widgets__error">{{ makeError }}</span>
      </p>
    </div>

    <div v-if="editing" class="widgets__card" data-theme-surface="card" data-testid="widgets-editor">
      <h5 class="widgets__label">{{ t('widgets.editor') }}</h5>
      <div class="widgets__editor">
        <div v-if="sketch" class="widgets__tile widgets__tile--big widgets__tile--layout" :style="swatch(editing.draft.color)" role="img" :aria-label="t('widgets.layout.preview')" data-testid="widgets-layout-sketch">
          <span class="widgets__tile-title">{{ ICON_GLYPHS[editing.draft.icon] }} {{ editing.draft.title }}</span>
          <WidgetLayoutPreview :node="sketch" :pickable="layoutMode === 'visual'" :selected="picked" @select="id => picked = id" />
        </div>
        <div v-else class="widgets__tile widgets__tile--big" :style="swatch(editing.draft.color)" aria-hidden="true">
          <span class="widgets__tile-title">{{ ICON_GLYPHS[editing.draft.icon] }} {{ editing.draft.title }}</span>
          <span class="widgets__tile-kind">{{ t(`widgets.kinds.${editing.draft.kind}`) }}</span>
        </div>
        <div class="widgets__fields">
          <label class="widgets__field">{{ t('widgets.fields.title') }}
            <NInput v-model:value="editing.draft.title" size="small" :maxlength="WIDGET_LIMITS.title" data-testid="widgets-field-title" />
          </label>
          <label class="widgets__field">{{ t('widgets.fields.kind') }}
            <NSelect v-model:value="editing.draft.kind" size="small" :options="kindOptions" />
          </label>
          <label class="widgets__field">{{ t('widgets.fields.color') }}
            <NSelect v-model:value="editing.draft.color" size="small" :options="colorOptions" />
          </label>
          <label class="widgets__field">{{ t('widgets.fields.icon') }}
            <NSelect v-model:value="editing.draft.icon" size="small" :options="iconOptions" />
          </label>
          <template v-if="editing.draft.kind === 'counter'">
            <label class="widgets__field">{{ t('widgets.fields.goal') }}
              <NInputNumber v-model:value="editing.draft.goal" size="small" :min="0" :max="WIDGET_LIMITS.goal" />
            </label>
            <label class="widgets__field">{{ t('widgets.fields.unit') }}
              <NInput v-model:value="editing.draft.unit" size="small" :maxlength="WIDGET_LIMITS.unit" />
            </label>
            <label class="widgets__field widgets__field--inline">
              <NSwitch v-model:value="editing.draft.daily" size="small" /> {{ t('widgets.fields.daily') }}
            </label>
          </template>
          <label v-if="editing.draft.kind === 'list' || editing.draft.kind === 'countdown'" class="widgets__field">{{ t('widgets.fields.source') }}
            <NSelect v-model:value="editing.draft.source" size="small" :options="sourceOptions" />
          </label>
          <label v-if="editing.draft.kind === 'list' && editing.draft.source === 'allglance'" class="widgets__field">{{ t('widgets.fields.project') }}
            <NInput v-model:value="editing.draft.project" size="small" :maxlength="WIDGET_LIMITS.project" placeholder="Groceries" />
            <span class="section-hint">{{ t('widgets.hints.project') }}</span>
          </label>
          <template v-if="editing.draft.kind === 'countdown'">
            <label class="widgets__field">{{ t('widgets.fields.date') }}
              <NInput v-model:value="editing.draft.date" size="small" :maxlength="16" placeholder="2027-07-04 09:00" />
              <span class="section-hint">{{ t('widgets.hints.date') }}</span>
            </label>
            <label class="widgets__field">{{ t('widgets.fields.label') }}
              <NInput v-model:value="editing.draft.label" size="small" :maxlength="WIDGET_LIMITS.label" />
            </label>
          </template>
          <div v-if="editing.draft.kind === 'custom'" class="widgets__field--wide widgets__modes" role="group" :aria-label="t('widgets.layout.field')">
            <NButton size="small" :type="layoutMode === 'visual' ? 'primary' : 'default'" :aria-pressed="layoutMode === 'visual'" data-testid="widgets-mode-visual" @click="layoutMode = 'visual'">{{ t('widgets.pieces.visual') }}</NButton>
            <NButton size="small" :type="layoutMode === 'json' ? 'primary' : 'default'" :aria-pressed="layoutMode === 'json'" data-testid="widgets-mode-json" @click="layoutMode = 'json'">{{ t('widgets.pieces.json') }}</NButton>
          </div>
          <WidgetLayoutEditor
            v-if="editing.draft.kind === 'custom' && layoutMode === 'visual' && handLayout"
            :model-value="handLayout"
            :selected="picked"
            :feeds="house.feeds"
            :ha="house.haEntities"
            :ha-actions="house.haActions"
            :links="house.links"
            @update:model-value="onHandEdit"
            @update:selected="id => picked = id"
          />
          <label v-if="editing.draft.kind === 'custom' && layoutMode === 'json'" class="widgets__field widgets__field--wide">{{ t('widgets.layout.field') }}
            <NInput
              :value="layoutText"
              type="textarea"
              size="small"
              :autosize="{ minRows: 6, maxRows: 18 }"
              class="widgets__code"
              data-testid="widgets-layout-json"
              @update:value="onLayoutInput"
            />
            <span class="section-hint">{{ t('widgets.layout.hint') }} {{ t('widgets.layout.previewHint') }}</span>
            <span v-if="layoutError" class="widgets__error" role="status" aria-live="polite">{{ layoutError }}</span>
          </label>
          <label v-if="editing.draft.kind === 'note'" class="widgets__field">{{ t('widgets.fields.text') }}
            <NInput v-model:value="editing.draft.text" type="textarea" size="small" :maxlength="WIDGET_LIMITS.text" :autosize="{ minRows: 2, maxRows: 5 }" />
          </label>
        </div>
      </div>
      <div v-if="modelReady" class="widgets__steps" data-testid="widgets-steps">
        <label for="widgets-change" class="widgets__label">{{ t('widgets.steps.label') }}</label>
        <ol v-if="asked.length" class="widgets__asked" :aria-label="t('widgets.steps.asked')">
          <li v-for="(ask, index) in asked" :key="index">{{ ask }}</li>
        </ol>
        <div class="widgets__row">
          <NInput
            v-model:value="change" :input-props="{ id: 'widgets-change' }" :placeholder="t('widgets.steps.placeholder')"
            :maxlength="600" class="widgets__describe-input" data-testid="widgets-change" @keydown.enter="changeIt"
          />
          <NButton size="small" type="primary" secondary :loading="changing" :disabled="!change.trim()" data-testid="widgets-change-go" @click="changeIt">{{ t('widgets.steps.go') }}</NButton>
          <NButton size="small" quaternary :disabled="!versions.length || changing" data-testid="widgets-undo" @click="undo">{{ t('widgets.steps.undo') }}</NButton>
        </div>
        <p class="section-hint" role="status" aria-live="polite">
          <template v-if="changing">{{ t('widgets.making') }}</template>
          <span v-else-if="changeError" class="widgets__error">{{ changeError }}</span>
        </p>
      </div>
      <div class="widgets__row">
        <NButton type="primary" size="small" :loading="saving" data-testid="widgets-save" @click="save">{{ t('widgets.save') }}</NButton>
        <NButton size="small" quaternary @click="editing = null; resetSteps()">{{ t('widgets.cancel') }}</NButton>
      </div>
    </div>

    <h5 class="widgets__label">{{ t('widgets.yours') }}</h5>
    <ul v-if="widgets.length" class="widgets__mine" data-testid="widgets-mine">
      <li v-for="widget in widgets" :key="widget.id" class="widgets__mine-item" data-testid="widgets-mine-item">
        <span class="widgets__dot" :style="swatch(widget.color)" aria-hidden="true">{{ ICON_GLYPHS[widget.icon] }}</span>
        <div class="widgets__mine-text">
          <strong>{{ widget.title }}</strong>
          <span>{{ t(`widgets.kinds.${widget.kind}`) }} · {{ headline(previews[widget.id]) }}</span>
          <span v-if="previews[widget.id]?.error" class="widgets__error">{{ previews[widget.id].error }}</span>
          <div
            v-if="previews[widget.id]?.view.kind === 'custom'"
            class="widgets__tile widgets__tile--layout widgets__tile--mine"
            :style="swatch(widget.color)"
            role="img"
            :aria-label="t('widgets.layout.preview')"
            data-testid="widgets-layout-live"
          >
            <WidgetLayoutPreview :node="(previews[widget.id].view as { kind: 'custom'; root: any }).root" />
          </div>
        </div>
        <NButton size="small" quaternary @click="edit(widget)">{{ t('widgets.edit') }}</NButton>
        <NButton size="small" quaternary :aria-label="t('widgets.removeLabel', { name: widget.title })" @click="confirmRemove(widget)">{{ t('widgets.remove') }}</NButton>
      </li>
    </ul>
    <p v-else class="section-hint">{{ t('widgets.none') }}</p>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.sub-title {
  margin: 22px 0 4px;
  font-size: calc(var(--font-size-base, 14px) * 14 / 14);
  font-weight: 600;
  color: $text-primary;
}

.section-hint {
  margin: 0 0 10px;
  color: $text-secondary;
  font-size: calc(var(--font-size-base, 14px) * 13 / 14);
}

.widgets__label {
  display: block;
  margin: 14px 0 6px;
  color: $text-primary;
  font-size: 13px;
  font-weight: 600;
}

.widgets__error {
  color: $error;
  font-size: 13px;
}

.widgets__gallery {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 12px;
  margin: 0;
  padding: 0;
  list-style: none;

  li {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    text-align: center;
  }
}

.widgets__tile {
  display: flex;
  width: 100%;
  min-height: 96px;
  flex-direction: column;
  justify-content: space-between;
  padding: 12px;
  /* theme-exception: preview -- The tile shows the exact colour the phone draws this widget in. */
  background: var(--widget-bg);
  /* theme-exception: preview -- Widget text is always light on its dark preset colour, as on the phone. */
  color: #fff;
  border: 0;
  border-radius: 18px;
  font: inherit;
  text-align: start;
  cursor: pointer;

  &:focus-visible { outline: 2px solid $accent-primary; outline-offset: 2px; }
}

.widgets__tile--big {
  width: 180px;
  min-height: 140px;
  cursor: default;
}

.widgets__tile-title { font-size: 14px; font-weight: 600; }

.widgets__tile--layout {
  width: 300px;
  justify-content: flex-start;
  gap: 8px;
}

.widgets__tile--mine { margin-top: 6px; cursor: default; }
.widgets__steps { margin-top: 12px; }
.widgets__asked {
  margin: 0 0 8px;
  padding-inline-start: 20px;
  color: $text-secondary;
  font-size: 13px;
}
.widgets__field--wide { grid-column: 1 / -1; }
.widgets__modes { display: flex; gap: 6px; }
.widgets__code :deep(textarea) { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
.widgets__tile-kind { font-size: 20px; font-weight: 700; }
.widgets__name { color: $text-primary; font-size: 13px; }
.widgets__needs { color: $text-muted; font-size: 12px; }

.widgets__describe { margin-top: 16px; }

.widgets__row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 8px;
}

.widgets__describe-input { flex: 1; min-width: 220px; }

.widgets__card {
  margin: 14px 0;
  padding: 14px 16px;
  background: $bg-card;
  color: $text-primary;
  border: var(--border-width, 1px) solid $border-light;
  border-radius: var(--radius-component, 8px);
}

.widgets__editor {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 16px;
  margin-bottom: 12px;
}

.widgets__fields {
  display: grid;
  flex: 1;
  min-width: 240px;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 10px;
}

.widgets__field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  color: $text-secondary;
  font-size: 12px;

  .section-hint { margin: 0; font-size: 12px; }
}

.widgets__field--inline { flex-direction: row; align-items: center; gap: 8px; }

.widgets__mine {
  margin: 0;
  padding: 0;
  list-style: none;
  border-top: var(--border-width, 1px) solid $border-light;
}

.widgets__mine-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 0;
  border-bottom: var(--border-width, 1px) solid $border-light;
}

.widgets__dot {
  display: inline-flex;
  width: 34px;
  height: 34px;
  flex: none;
  align-items: center;
  justify-content: center;
  /* theme-exception: preview -- The dot shows the exact colour the phone draws this widget in. */
  background: var(--widget-bg);
  border-radius: 10px;
}

.widgets__mine-text {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
  color: $text-muted;
  font-size: 12px;

  strong { color: $text-primary; font-size: 13px; }
}
</style>
