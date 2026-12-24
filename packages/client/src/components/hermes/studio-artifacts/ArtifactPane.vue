<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { NButton, NInput, NSpin, useMessage } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import { fetchArtifact, previewArtifact, reportArtifactPreview, updateArtifact, type ArtifactPreview } from '@/api/studio/artifacts'
import type { PinClick, PinDot } from '../../../../../shared/artifact-preview'
import { isPaper, type Artifact } from '../../../../../shared/artifacts'
import type { CustomLayout } from '../../../../../shared/widget-layout'
import ArtifactFrame from './ArtifactFrame.vue'
import ArtifactShare from './ArtifactShare.vue'
import WidgetLayoutEditor from '../settings/WidgetLayoutEditor.vue'
import { codeDrafts } from './code-drafts'

const CodeEditor = defineAsyncComponent(() => import('./CodeEditor.vue'))

/**
 * The artifact beside the chat (docs/artifacts.md), like Claude's: it opens
 * when the chat makes or changes one. Comment: click spots or pieces and
 * write notes; Send puts them in this chat as your next message, and the chat
 * changes the artifact. Code edits the source; widgets can also be edited by piece.
 */
const props = defineProps<{ id: string; rev: number; busy?: boolean }>()
const emit = defineEmits<{ close: []; send: [text: string] }>()
const { t } = useI18n()
const toast = useMessage()
const router = useRouter()

const artifact = ref<Artifact | null>(null)
const preview = ref<ArtifactPreview | null>(null)
const loadError = ref('')
const mode = ref<'preview' | 'code' | 'edit'>('preview')
const saving = ref(false)
const isWidget = computed(() => preview.value?.stack === 'widget')
const paper = computed(() => isPaper(preview.value?.stack))
const sharing = ref(false)
const shareBase = ref('')
const showShare = ref(false)

async function load() {
  const id = props.id
  loadError.value = ''
  try {
    const [answer, drawn] = await Promise.all([fetchArtifact(id), previewArtifact(id)])
    if (id !== props.id) return
    artifact.value = answer.artifact
    sharing.value = answer.sharing
    shareBase.value = answer.shareBase
    preview.value = drawn
  } catch {
    if (id === props.id) loadError.value = t('artifacts.pane.gone')
  }
}

async function drawn(ok: boolean, error: string) {
  try { await reportArtifactPreview(props.id, ok, error) } catch { /* the chat just won't see it */ }
}

// --- Comment: pins and notes, sent as your next message ----------------------------------

interface Pin extends PinClick { n: number; text: string }
const commenting = ref(false)
const pins = ref<Pin[]>([])
const pending = ref<PinClick | null>(null)
const noteText = ref('')
const noteBox = ref<InstanceType<typeof NInput> | null>(null)
const dots = computed<PinDot[]>(() => [
  ...pins.value.map(p => ({ n: p.n, x: p.x, y: p.y, slide: p.slide })),
  ...(pending.value ? [{ n: pins.value.length + 1, x: pending.value.x, y: pending.value.y, slide: pending.value.slide }] : []),
])
watch(commenting, on => { if (!on) pending.value = null })

async function onPin(click: PinClick) {
  pending.value = click
  noteText.value = ''
  await nextTick()
  noteBox.value?.focus()
}

function addNote() {
  if (!pending.value || !noteText.value.trim()) return
  pins.value = [...pins.value, { ...pending.value, n: pins.value.length + 1, text: noteText.value.trim() }]
  pending.value = null
  noteText.value = ''
}

function removePin(n: number) {
  pins.value = pins.value.filter(p => p.n !== n).map((p, i) => ({ ...p, n: i + 1 }))
}

/** Where a note points, in words the model reads. */
function where(pin: PinClick): string {
  const at = isWidget.value ? `${Math.round(pin.x)}% across, ${Math.round(pin.y)}% down` : `${Math.round(pin.x)}% across, ${Math.round(pin.y)} px down`
  return `${pin.target || 'a spot'} (${pin.slide ? `slide ${pin.slide}, ` : ''}${at})`
}

function send() {
  if (pending.value && noteText.value.trim()) addNote()
  if (!artifact.value || !pins.value.length || props.busy) return
  const a = artifact.value
  const lines = pins.value.map(p => `${p.n}. On ${where(p)}: ${p.text}`)
  emit('send', [
    `Notes on the artifact "${a.title}" (id ${a.id}, version ${a.versions.length}):`,
    ...lines,
    '',
    'Change it with ekko_studio_use_artifacts update (send the whole content), then tell me what you changed.',
  ].join('\n'))
  pins.value = []
  commenting.value = false
}

// --- Code: edit the source, save it as a new version ---------------------------------------

const codeError = ref('')
/** Your unsaved text, kept when the panel closes or the chat makes a newer version. */
const codeDraft = computed(() => codeDrafts.get(props.id))
const code = computed({
  get: () => codeDraft.value?.text ?? artifact.value?.content ?? '',
  set: text => {
    if (!artifact.value) return
    if (text === artifact.value.content) codeDrafts.delete(props.id)
    else codeDrafts.set(props.id, { text, from: codeDraft.value?.from ?? artifact.value.content })
  },
})
const newerThanDraft = computed(() => !!codeDraft.value && !!artifact.value && codeDraft.value.from !== artifact.value.content)

function discardCode() {
  codeDrafts.delete(props.id)
  codeError.value = ''
}

async function saveCode() {
  const draft = codeDraft.value
  if (!artifact.value || !draft || saving.value) return
  const id = artifact.value.id
  saving.value = true
  codeError.value = ''
  try {
    await updateArtifact(id, { content: draft.text, note: t('artifacts.pane.editNote') })
    codeDrafts.delete(id)
    if (id !== props.id) return
    handLayout.value = null
    mode.value = 'preview'
    await load()
    toast.success(t('artifacts.saved'))
  } catch (error) {
    // The failed checks say what to fix, so they stay beside the code.
    codeError.value = error instanceof Error ? error.message : t('artifacts.actionFailed')
  } finally { saving.value = false }
}

// --- Edit by hand (widgets) ------------------------------------------------------------

const handLayout = ref<CustomLayout | null>(null)
const picked = ref('0')
const handDraft = computed(() => {
  if (!preview.value?.compiled || !isWidget.value) return null
  try { return JSON.parse(preview.value.compiled) as Record<string, unknown> & { custom?: CustomLayout } } catch { return null }
})
watch([mode, handDraft], () => {
  if (mode.value === 'edit' && handDraft.value?.custom && !handLayout.value) { handLayout.value = JSON.parse(JSON.stringify(handDraft.value.custom)); picked.value = '0' }
  if (mode.value !== 'preview') commenting.value = false
})
const handPreview = computed<ArtifactPreview | null>(() => preview.value && handLayout.value && handDraft.value
  ? { ...preview.value, compiled: JSON.stringify({ ...handDraft.value, custom: handLayout.value }) }
  : null)
const handChanged = computed(() => !!handLayout.value && JSON.stringify(handLayout.value) !== JSON.stringify(handDraft.value?.custom))

async function saveHand() {
  if (!artifact.value || !handLayout.value || saving.value) return
  let base: Record<string, unknown> = {}
  try { base = JSON.parse(artifact.value.content) } catch { base = { ...(handDraft.value || {}) } }
  saving.value = true
  try {
    await updateArtifact(artifact.value.id, { content: JSON.stringify({ ...base, custom: handLayout.value }, null, 2), note: t('artifacts.pane.editNote') })
    handLayout.value = null
    mode.value = 'preview'
    await load()
    toast.success(t('artifacts.saved'))
  } catch (error) {
    toast.error(error instanceof Error ? error.message : t('artifacts.actionFailed'))
  } finally { saving.value = false }
}

// A new artifact starts clean; a new version of the same one keeps your unsent notes.
watch(() => [props.id, props.rev], (next, before) => {
  if (!before || next[0] !== before[0]) { pins.value = []; pending.value = null; commenting.value = false; mode.value = 'preview'; handLayout.value = null; codeError.value = ''; showShare.value = false }
  load()
}, { immediate: true })

const openPage = () => router.push({ name: 'artifacts', query: { open: props.id } })
</script>

<template>
  <section class="artifact-pane" :aria-label="artifact ? t('artifacts.previewOf', { name: artifact.title }) : t('artifacts.title')" data-testid="artifact-pane">
    <header class="artifact-pane__head">
      <div class="artifact-pane__name">
        <strong>{{ artifact?.title || t('artifacts.title') }}</strong>
        <span v-if="artifact" class="artifact-pane__muted">{{ t('artifacts.versionN', { n: artifact.versions.length }) }}</span>
      </div>
      <NButton v-if="sharing && preview && !isWidget" size="small" quaternary :aria-expanded="showShare" data-testid="artifact-pane-share" @click="showShare = !showShare">{{ t('artifacts.share.button') }}</NButton>
      <NButton size="small" quaternary :aria-label="t('artifacts.pane.page')" :title="t('artifacts.pane.page')" @click="openPage">↗</NButton>
      <NButton size="small" quaternary :aria-label="t('artifacts.pane.close')" :title="t('artifacts.pane.close')" data-testid="artifact-pane-close" @click="emit('close')">✕</NButton>
    </header>

    <ArtifactShare v-if="showShare && artifact" :artifact="artifact" :base="shareBase" @changed="next => artifact = next" />

    <div class="artifact-pane__bar" role="group" :aria-label="t('artifacts.show')">
      <button type="button" class="artifact-pane__chip" :aria-pressed="mode === 'preview'" @click="mode = 'preview'">{{ t('artifacts.views.preview') }}</button>
      <button type="button" class="artifact-pane__chip" :aria-pressed="mode === 'code'" data-testid="artifact-pane-code" @click="mode = 'code'">{{ paper ? t('artifacts.editText') : t('artifacts.views.code') }}</button>
      <button v-if="isWidget" type="button" class="artifact-pane__chip" :aria-pressed="mode === 'edit'" data-testid="artifact-pane-edit" @click="mode = 'edit'">{{ t('artifacts.pane.edit') }}</button>
      <span class="artifact-pane__gap" />
      <button
        v-if="mode === 'preview'"
        type="button"
        class="artifact-pane__chip"
        :aria-pressed="commenting"
        data-testid="artifact-comment-mode"
        @click="commenting = !commenting"
      >{{ commenting ? t('artifacts.pane.commentOn') : t('artifacts.pane.comment') }}</button>
    </div>

    <p v-if="loadError" class="artifact-pane__muted" role="alert">{{ loadError }}</p>
    <div v-else-if="!preview || !artifact" class="artifact-pane__loading"><NSpin size="small" /><span class="artifact-pane__muted">{{ t('artifacts.pane.loading') }}</span></div>

    <div v-else class="artifact-pane__body">
      <template v-if="mode === 'preview'">
        <p v-if="commenting" class="artifact-pane__muted" role="status" aria-live="polite">{{ t('artifacts.pane.commentHint') }}</p>
        <ArtifactFrame
          :key="`${artifact.id}-${artifact.versions.length}-${rev}`"
          :preview="preview"
          :title="artifact.title"
          :pin-mode="commenting"
          :pins="dots"
          @drawn="drawn"
          @pin="onPin"
        />
      </template>

      <template v-else-if="mode === 'code'">
        <p v-if="newerThanDraft" class="artifact-pane__muted" role="status">{{ t('artifacts.pane.codeNewer', { n: artifact.versions.length }) }}</p>
        <CodeEditor
          :key="artifact.id"
          v-model="code"
          :language="isWidget ? 'json' : paper ? 'markdown' : 'javascript'"
          :label="isWidget ? t('artifacts.widgetJson') : paper ? t('artifacts.text') : t('artifacts.code')"
          data-testid="artifact-pane-source"
          @save="saveCode"
        />
        <p v-if="codeError" class="artifact-pane__error" role="alert" data-testid="artifact-code-error">{{ codeError }}</p>
        <div class="artifact-pane__row">
          <NButton type="primary" size="small" :loading="saving" :disabled="!codeDraft" data-testid="artifact-save-code" @click="saveCode">{{ t('artifacts.saveVersion') }}</NButton>
          <NButton size="small" :disabled="!codeDraft || saving" data-testid="artifact-discard-code" @click="discardCode">{{ t('artifacts.pane.discard') }}</NButton>
          <span v-if="codeDraft" class="artifact-pane__muted">{{ t('artifacts.pane.unsaved') }}</span>
        </div>
      </template>

      <template v-else>
        <p class="artifact-pane__muted">{{ t('artifacts.pane.editHint') }}</p>
        <ArtifactFrame v-if="handPreview" :preview="handPreview" :title="artifact.title" pickable :selected="picked" @select="id => picked = id" />
        <p v-else class="artifact-pane__muted" role="status">{{ t('artifacts.pane.cannotEdit') }}</p>
        <div v-if="handLayout" class="artifact-pane__edit" data-testid="artifact-hand-edit">
          <WidgetLayoutEditor v-model="handLayout" v-model:selected="picked" :links="preview.links" />
          <div class="artifact-pane__row">
            <NButton type="primary" size="small" :loading="saving" :disabled="!handChanged" data-testid="artifact-save-hand" @click="saveHand">{{ t('artifacts.saveVersion') }}</NButton>
            <NButton size="small" :disabled="!handChanged" @click="handLayout = JSON.parse(JSON.stringify(handDraft?.custom))">{{ t('artifacts.pane.discard') }}</NButton>
          </div>
        </div>
      </template>
    </div>

    <footer v-if="mode === 'preview' && (pending || pins.length)" class="artifact-pane__notes" data-testid="artifact-notes">
      <form v-if="pending" class="artifact-pane__note" data-testid="artifact-pin-form" @submit.prevent="addNote">
        <label class="artifact-pane__field">
          <span>{{ t('artifacts.pane.noteOn', { n: pins.length + 1, target: pending.target || t('artifacts.pane.spot') }) }}</span>
          <NInput
            ref="noteBox"
            v-model:value="noteText"
            type="textarea"
            size="small"
            :maxlength="1000"
            :autosize="{ minRows: 1, maxRows: 5 }"
            :placeholder="t('artifacts.pane.notePlaceholder')"
            data-testid="artifact-pin-text"
            @keydown.enter.exact.prevent="addNote"
          />
        </label>
        <div class="artifact-pane__row">
          <NButton size="small" attr-type="submit" :disabled="!noteText.trim()" data-testid="artifact-pin-add">{{ t('artifacts.pane.add') }}</NButton>
          <NButton size="small" quaternary data-testid="artifact-pin-cancel" @click="pending = null">{{ t('artifacts.pane.cancel') }}</NButton>
        </div>
      </form>
      <ol v-if="pins.length" class="artifact-pane__pins">
        <li v-for="pin in pins" :key="pin.n" data-testid="artifact-note">
          <span class="artifact-pane__n" aria-hidden="true">{{ pin.n }}</span>
          <span class="artifact-pane__pin-text"><span class="artifact-pane__muted">{{ pin.target || t('artifacts.pane.spot') }}</span> {{ pin.text }}</span>
          <button type="button" class="artifact-pane__x" :aria-label="t('artifacts.pane.removeNote', { n: pin.n })" @click="removePin(pin.n)">✕</button>
        </li>
      </ol>
      <div v-if="pins.length" class="artifact-pane__row">
        <NButton type="primary" size="small" :disabled="busy" data-testid="artifact-notes-send" @click="send">{{ t('artifacts.pane.send', { n: pins.length }, pins.length) }}</NButton>
        <span class="artifact-pane__muted" role="status">{{ busy ? t('artifacts.pane.busy') : t('artifacts.pane.sendHint') }}</span>
      </div>
    </footer>
  </section>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.artifact-pane {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 8px;
  height: 100%;
  min-width: 0;
  min-height: 0;
  padding: 10px 12px;
  color: $text-primary;
  font-size: 13px;
}

.artifact-pane__head {
  display: flex;
  align-items: center;
  gap: 4px;
}

.artifact-pane__name {
  display: flex;
  flex: 1;
  min-width: 0;
  gap: 8px;
  align-items: baseline;

  strong {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}

.artifact-pane__muted {
  margin: 0;
  color: $text-muted;
  font-size: 12px;
}

.artifact-pane__bar {
  display: flex;
  gap: 6px;
  align-items: center;
  flex-wrap: wrap;
}

.artifact-pane__gap {
  flex: 1;
}

.artifact-pane__chip {
  min-height: 32px;
  border: var(--border-width, 1px) solid $border-light;
  background: transparent;
  color: $text-secondary;
  border-radius: 999px;
  padding: 4px 12px;
  font-size: 12px;
  cursor: pointer;

  &[aria-pressed='true'] {
    border-color: var(--accent-primary);
    color: $text-primary;
    font-weight: 600;
  }

  &:focus-visible {
    outline: 2px solid var(--accent-primary);
    outline-offset: 2px;
  }
}

.artifact-pane__loading {
  display: flex;
  gap: 8px;
  align-items: center;
}

.artifact-pane__body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.artifact-pane__error {
  max-height: 120px;
  margin: 0;
  overflow: auto;
  color: var(--error);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.artifact-pane__edit {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 10px;
}

.artifact-pane__notes {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 8px;
  border-top: var(--border-width, 1px) solid $border-light;
}

.artifact-pane__note,
.artifact-pane__field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.artifact-pane__row {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}

.artifact-pane__pins {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 160px;
  margin: 0;
  padding: 0;
  overflow: auto;
  list-style: none;

  li {
    display: flex;
    gap: 8px;
    align-items: flex-start;
  }
}

.artifact-pane__n {
  display: inline-grid;
  flex: none;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: 50% 50% 50% 0;
  background: var(--accent-primary);
  color: var(--text-on-accent);
  font-size: 11px;
  font-weight: 700;
}

.artifact-pane__pin-text {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.artifact-pane__x {
  min-width: 32px;
  min-height: 32px;
  border: none;
  background: transparent;
  color: $text-muted;
  cursor: pointer;

  &:focus-visible {
    outline: 2px solid var(--accent-primary);
  }
}
</style>
