<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NButton, NCheckbox, NInput, NPopconfirm, NSelect, useMessage } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import {
  artifactToPhone, createArtifact, deleteArtifact, deleteArtifactType, fetchArtifacts, previewArtifact, reportArtifactPreview,
  revertArtifact, saveArtifactType, updateArtifact, type ArtifactPreview,
} from '@/api/studio/artifacts'
import { ARTIFACT_STACKS, checkInfo, DEFAULT_TYPE, parseJson, shouldChecks, TYPE_ID, type Artifact, type ArtifactType } from '../../../../shared/artifacts'
import ArtifactFrame from '@/components/hermes/studio-artifacts/ArtifactFrame.vue'
import ArtifactNotes from '@/components/hermes/studio-artifacts/ArtifactNotes.vue'
import WidgetLayoutEditor from '@/components/hermes/settings/WidgetLayoutEditor.vue'
import type { PinClick, PinDot } from '../../../../shared/artifact-preview'
import type { CustomLayout } from '../../../../shared/widget-layout'

/**
 * Sidebar → Artifacts (docs/artifacts.md): what your chats made (widgets,
 * dashboards, website designs, React apps), drawn, with their checks and
 * versions; and the types chats make them from, which super admins edit.
 */
const { t } = useI18n()
const toast = useMessage()
const route = useRoute()
const router = useRouter()

const artifacts = ref<Artifact[]>([])
const types = ref<ArtifactType[]>([])
const feeds = ref<string[]>([])
const canEditTypes = ref(false)
const loaded = ref(false)
const loadError = ref('')
const tab = ref<'made' | 'types'>(route.query.type ? 'types' : 'made')
const selected = ref(String(route.query.open || ''))
const selectedType = ref(String(route.query.type || ''))
const busy = ref(false)

async function load() {
  try {
    const status = await fetchArtifacts()
    artifacts.value = status.artifacts
    types.value = status.types
    feeds.value = status.feeds
    canEditTypes.value = status.canEditTypes
    loadError.value = ''
    if (!selected.value && artifacts.value.length) selected.value = artifacts.value[0].id
    if (!selectedType.value && types.value.length) selectedType.value = types.value[0].id
  } catch {
    loadError.value = t('artifacts.loadFailed')
  } finally {
    loaded.value = true
  }
}
onMounted(load)

watch([selected, selectedType, tab], () => {
  const query = tab.value === 'types' ? { type: selectedType.value || undefined } : { open: selected.value || undefined }
  router.replace({ query }).catch(() => {})
})

const typeName = (id: string) => types.value.find(type => type.id === id)?.name ?? id
const when = (at: number) => at ? new Date(at).toLocaleString() : ''

// --- One artifact ------------------------------------------------------------------

const artifact = computed(() => artifacts.value.find(a => a.id === selected.value) ?? null)
const artifactType = computed(() => artifact.value ? types.value.find(type => type.id === artifact.value!.type) ?? null : null)
const view = ref<'preview' | 'edit' | 'code' | 'data' | 'versions'>('preview')
const views = computed(() => artifactType.value?.stack === 'widget'
  ? (['preview', 'edit', 'code', 'data', 'versions'] as const)
  : (['preview', 'code', 'data', 'versions'] as const))
const width = ref<0 | 390 | 768>(0)
const preview = ref<ArtifactPreview | null>(null)
const previewError = ref('')
const draft = ref({ title: '', content: '', data: '', feed: '', note: '' })
const showChecks = ref(false)
const allPassed = computed(() => !!artifact.value?.checks.length && artifact.value.checks.every(check => check.ok))

function replace(next: Artifact) {
  artifacts.value = [next, ...artifacts.value.filter(a => a.id !== next.id)]
  selected.value = next.id
}

async function loadPreview() {
  const id = selected.value
  preview.value = null
  previewError.value = ''
  if (!id) return
  try {
    const answer = await previewArtifact(id)
    if (selected.value === id) preview.value = answer
  } catch (error) {
    previewError.value = error instanceof Error ? error.message : t('artifacts.actionFailed')
  }
}

// --- Notes: Comment mode pins a spot; the notes panel sends them to the chat ------------

const pinMode = ref(false)
const pending = ref<PinClick | null>(null)
const pins = computed<PinDot[]>(() => (artifact.value?.comments ?? [])
  .map((note, i) => ({ note, n: i + 1 }))
  .filter(({ note }) => note.spot)
  .map(({ note, n }) => ({ n, x: note.x, y: note.y, done: note.status === 'done' })))
function onPin(click: PinClick) { pending.value = click }
function onNotes(next: Artifact) {
  const before = artifacts.value.find(a => a.id === next.id)
  artifacts.value = artifacts.value.map(a => a.id === next.id ? next : a)
  if (before && before.versions.length !== next.versions.length) toast.success(t('artifacts.notes.newVersion', { n: next.versions.length }))
}
watch(selected, () => { pending.value = null; pinMode.value = false; handLayout.value = null })
watch(pinMode, on => { if (!on) pending.value = null })
const undo = () => artifact.value && artifact.value.versions.length > 1 && bringBack(artifact.value.versions.length - 2)

// --- Edit by hand (widgets): the Studio Own layout editor on this artifact's layout -----

const handLayout = ref<CustomLayout | null>(null)
const picked = ref('0')
const handDraft = computed(() => {
  if (!preview.value?.compiled || preview.value.stack !== 'widget') return null
  try { return JSON.parse(preview.value.compiled) as Record<string, unknown> & { custom?: CustomLayout } } catch { return null }
})
watch([view, handDraft], ([next]) => {
  if (next === 'edit' && handDraft.value?.custom && !handLayout.value) { handLayout.value = JSON.parse(JSON.stringify(handDraft.value.custom)); picked.value = '0' }
  if (next !== 'preview') pinMode.value = false
})
/** The sketch while you edit: your layout, not saved yet. */
const handPreview = computed<ArtifactPreview | null>(() => preview.value && handLayout.value && handDraft.value
  ? { ...preview.value, compiled: JSON.stringify({ ...handDraft.value, custom: handLayout.value }) }
  : null)
const handChanged = computed(() => !!handLayout.value && JSON.stringify(handLayout.value) !== JSON.stringify(handDraft.value?.custom))

async function saveHand() {
  if (!artifact.value || !handLayout.value || busy.value) return
  let base: Record<string, unknown> = {}
  try { base = JSON.parse(artifact.value.content) } catch { base = { ...(handDraft.value || {}) } }
  busy.value = true
  try {
    replace((await updateArtifact(artifact.value.id, { content: JSON.stringify({ ...base, custom: handLayout.value }, null, 2), note: draft.value.note || t('artifacts.edit.note') })).artifact)
    handLayout.value = null
    view.value = 'preview'
    toast.success(t('artifacts.saved'))
  } catch (error) {
    toast.error(error instanceof Error ? error.message : t('artifacts.actionFailed'))
  } finally { busy.value = false }
}

watch(artifact, (next, before) => {
  if (!next) return
  draft.value = { title: next.title, content: next.content, data: next.data, feed: next.feed, note: '' }
  if (next.id !== before?.id || next.updatedAt !== before?.updatedAt) loadPreview()
}, { immediate: true })

async function drawn(ok: boolean, error: string) {
  const id = selected.value
  if (!id) return
  try { replaceQuietly(await reportArtifactPreview(id, ok, error)) } catch { /* the chat just won't see it */ }
}
/** Keeps the preview as it is: only the stored outcome changed. */
function replaceQuietly(answer: { artifact: Artifact }) {
  artifacts.value = artifacts.value.map(a => a.id === answer.artifact.id ? { ...answer.artifact, updatedAt: a.updatedAt } : a)
}

const dataProblem = computed(() => {
  const parsed = parseJson(draft.value.data)
  return parsed.ok ? '' : t('artifacts.badJson', { error: parsed.error })
})

async function save(fields: 'code' | 'data' | 'title') {
  if (!artifact.value || busy.value) return
  if (fields === 'data' && dataProblem.value) return
  busy.value = true
  try {
    const body = fields === 'code' ? { content: draft.value.content, note: draft.value.note }
      : fields === 'data' ? { data: draft.value.data, feed: draft.value.feed, note: draft.value.note }
        : { title: draft.value.title }
    replace((await updateArtifact(artifact.value.id, body)).artifact)
    toast.success(t('artifacts.saved'))
  } catch (error) {
    toast.error(error instanceof Error ? error.message : t('artifacts.actionFailed'))
  } finally { busy.value = false }
}

async function bringBack(version: number) {
  if (!artifact.value) return
  try {
    replace((await revertArtifact(artifact.value.id, version)).artifact)
    view.value = 'preview'
    toast.success(t('artifacts.broughtBack', { n: version + 1 }))
  } catch (error) { toast.error(error instanceof Error ? error.message : t('artifacts.actionFailed')) }
}

async function remove() {
  if (!artifact.value) return
  const id = artifact.value.id
  try {
    await deleteArtifact(id)
    artifacts.value = artifacts.value.filter(a => a.id !== id)
    selected.value = artifacts.value[0]?.id ?? ''
    toast.success(t('artifacts.removed'))
  } catch (error) { toast.error(error instanceof Error ? error.message : t('artifacts.actionFailed')) }
}

async function toPhone() {
  if (!artifact.value) return
  try {
    const { widget } = await artifactToPhone(artifact.value.id)
    toast.success(t('artifacts.onPhone', { name: widget.title }))
  } catch (error) { toast.error(error instanceof Error ? error.message : t('artifacts.actionFailed')) }
}

const openChat = () => artifact.value?.chat && router.push({ name: 'hermes.session', params: { sessionId: artifact.value.chat } })
const versionsNewestFirst = computed(() => (artifact.value?.versions ?? []).map((v, i) => ({ ...v, index: i })).reverse())
const feedOptions = computed(() => [{ value: '', label: t('artifacts.noFeed') }, ...feeds.value.map(name => ({ value: name, label: name }))])

// --- Types -------------------------------------------------------------------------

const type = computed(() => types.value.find(item => item.id === selectedType.value) ?? null)
const typeDraft = ref<ArtifactType | null>(null)
const newTypeId = ref('')
watch(type, next => { typeDraft.value = next ? { ...next, checks: [...next.checks] } : null }, { immediate: true })
const stackOptions = computed(() => ARTIFACT_STACKS.map(stack => ({ value: stack, label: t(`artifacts.stacks.${stack}`) })))
const typeChecks = computed(() => typeDraft.value ? shouldChecks(typeDraft.value.stack) : [])
const sampleProblem = computed(() => {
  if (!typeDraft.value) return ''
  const parsed = parseJson(typeDraft.value.sample)
  return parsed.ok ? '' : t('artifacts.badJson', { error: parsed.error })
})
const newTypeProblem = computed(() => {
  const id = newTypeId.value.trim()
  if (!id) return ''
  if (!TYPE_ID.test(id)) return t('artifacts.typeIdHint')
  return types.value.some(item => item.id === id) ? t('artifacts.typeIdTaken') : ''
})

function toggleCheck(id: string, on: boolean) {
  if (!typeDraft.value) return
  typeDraft.value.checks = on ? [...new Set([...typeDraft.value.checks, id])] : typeDraft.value.checks.filter(c => c !== id)
}

function putType(next: ArtifactType) {
  const at = types.value.findIndex(item => item.id === next.id)
  types.value = at < 0 ? [...types.value, next] : types.value.map(item => item.id === next.id ? next : item)
  selectedType.value = next.id
}

async function saveType() {
  if (!typeDraft.value || sampleProblem.value || busy.value) return
  busy.value = true
  try {
    putType((await saveArtifactType(typeDraft.value.id, typeDraft.value)).type)
    toast.success(t('artifacts.typeSaved'))
  } catch (error) { toast.error(error instanceof Error ? error.message : t('artifacts.actionFailed')) } finally { busy.value = false }
}

async function newType() {
  const id = newTypeId.value.trim()
  if (!id || newTypeProblem.value) return
  const start = types.value.find(item => item.id === DEFAULT_TYPE)
  try {
    putType((await saveArtifactType(id, { ...start, id, name: id, about: '', checks: start?.checks ?? [] })).type)
    newTypeId.value = ''
  } catch (error) { toast.error(error instanceof Error ? error.message : t('artifacts.actionFailed')) }
}

async function resetOrDeleteType() {
  if (!type.value) return
  const id = type.value.id
  try {
    const { type: back } = await deleteArtifactType(id)
    if (back) putType(back)
    else {
      types.value = types.value.filter(item => item.id !== id)
      selectedType.value = types.value[0]?.id ?? ''
    }
    toast.success(back ? t('artifacts.typeReset') : t('artifacts.typeRemoved'))
  } catch (error) { toast.error(error instanceof Error ? error.message : t('artifacts.actionFailed')) }
}

/** Makes an artifact from the type's starter, so you can see the type work before a chat uses it. */
async function tryType() {
  if (!type.value) return
  try {
    const { artifact: made } = await createArtifact({ type: type.value.id, title: t('artifacts.tryTitle', { name: type.value.name }), content: type.value.starter, note: t('artifacts.fromStarter') })
    replace(made)
    tab.value = 'made'
    view.value = 'preview'
  } catch (error) { toast.error(error instanceof Error ? error.message : t('artifacts.actionFailed')) }
}
</script>

<template>
  <div class="artifacts-view" data-testid="artifacts-view">
    <aside class="artifacts-card artifacts-list" data-theme-surface="card">
      <div class="artifacts-tabs" role="group" :aria-label="t('artifacts.title')">
        <button type="button" class="artifacts-chip" :aria-pressed="tab === 'made'" data-testid="artifacts-tab-made" @click="tab = 'made'">{{ t('artifacts.made') }}</button>
        <button type="button" class="artifacts-chip" :aria-pressed="tab === 'types'" data-testid="artifacts-tab-types" @click="tab = 'types'">{{ t('artifacts.types') }}</button>
      </div>
      <p v-if="loadError" class="artifacts-muted" role="alert">{{ loadError }}</p>
      <template v-if="tab === 'made'">
        <p v-if="loaded && !artifacts.length && !loadError" class="artifacts-muted" data-testid="artifacts-empty">{{ t('artifacts.none') }}</p>
        <button
          v-for="item in artifacts"
          :key="item.id"
          type="button"
          class="artifacts-list__item"
          :aria-current="selected === item.id ? 'page' : undefined"
          data-testid="artifact-item"
          @click="selected = item.id"
        >
          <span class="artifacts-list__name">{{ item.title }}</span>
          <span class="artifacts-muted">{{ typeName(item.type) }} · {{ t('artifacts.versionCount', { n: item.versions.length }, item.versions.length) }}</span>
        </button>
      </template>
      <template v-else>
        <button
          v-for="item in types"
          :key="item.id"
          type="button"
          class="artifacts-list__item"
          :aria-current="selectedType === item.id ? 'page' : undefined"
          data-testid="artifact-type-item"
          @click="selectedType = item.id"
        >
          <span class="artifacts-list__name">{{ item.name }}<template v-if="item.id === DEFAULT_TYPE"> · {{ t('artifacts.default') }}</template></span>
          <span class="artifacts-muted">{{ t(`artifacts.stacks.${item.stack}`) }}<template v-if="item.edited"> · {{ t('artifacts.edited') }}</template><template v-else-if="!item.builtIn"> · {{ t('artifacts.yours') }}</template></span>
        </button>
        <label v-if="canEditTypes" class="artifacts-field">
          <span>{{ t('artifacts.newType') }}</span>
          <NInput v-model:value="newTypeId" size="small" :placeholder="t('artifacts.newTypePlaceholder')" data-testid="artifact-type-new-id" @keyup.enter="newType" />
          <span v-if="newTypeProblem" class="artifacts-muted" role="alert">{{ newTypeProblem }}</span>
          <NButton size="small" :disabled="!newTypeId.trim() || !!newTypeProblem" data-testid="artifact-type-new" @click="newType">{{ t('artifacts.addType') }}</NButton>
        </label>
      </template>
    </aside>

    <section v-if="tab === 'made'" class="artifacts-card artifacts-main" data-theme-surface="card">
      <template v-if="artifact">
        <header class="artifacts-main__head">
          <label class="artifacts-title">
            <span class="artifacts-sr">{{ t('artifacts.titleLabel') }}</span>
            <NInput v-model:value="draft.title" size="small" :maxlength="80" data-testid="artifact-title" @blur="draft.title !== artifact.title && save('title')" @keyup.enter="save('title')" />
          </label>
          <span class="artifacts-badge">{{ typeName(artifact.type) }}</span>
          <div class="artifacts-main__actions">
            <NButton v-if="artifact.chat" size="small" data-testid="artifact-open-chat" @click="openChat">{{ t('artifacts.openChat') }}</NButton>
            <NButton v-if="artifactType?.stack === 'widget' && canEditTypes" size="small" type="primary" data-testid="artifact-to-phone" @click="toPhone">{{ t('artifacts.toPhone') }}</NButton>
            <NPopconfirm @positive-click="remove">
              <template #trigger>
                <NButton size="small" :aria-label="t('artifacts.removeLabel', { name: artifact.title })" data-testid="artifact-remove">{{ t('artifacts.remove') }}</NButton>
              </template>
              {{ t('artifacts.removeConfirm', { name: artifact.title }) }}
            </NPopconfirm>
          </div>
        </header>
        <p class="artifacts-muted">{{ artifact.by === 'agent' ? t('artifacts.byChat') : t('artifacts.byYou') }} · {{ when(artifact.updatedAt) }}</p>

        <div v-if="allPassed" class="artifacts-save">
          <span class="artifacts-muted" data-testid="artifact-checks-summary">{{ t('artifacts.allPassed', { n: artifact.checks.length }) }}</span>
          <button type="button" class="artifacts-link" :aria-expanded="showChecks" data-testid="artifact-checks-toggle" @click="showChecks = !showChecks">{{ showChecks ? t('artifacts.hideChecks') : t('artifacts.showChecks') }}</button>
        </div>
        <ul v-if="!allPassed || showChecks" class="artifacts-checks" :aria-label="t('artifacts.checks')" data-testid="artifact-checks">
          <li v-for="check in artifact.checks" :key="check.id" :class="{ 'is-failed': !check.ok }">
            <strong>{{ check.ok ? t('artifacts.passed') : check.level === 'must' ? t('artifacts.failed') : t('artifacts.warning') }}</strong>
            <span>{{ checkInfo(check.id)?.about ?? check.id }}</span>
            <span v-if="check.detail && !check.ok" class="artifacts-muted">{{ check.detail }}</span>
          </li>
        </ul>

        <div class="artifacts-tabs" role="group" :aria-label="t('artifacts.show')">
          <button v-for="item in views" :key="item" type="button" class="artifacts-chip" :aria-pressed="view === item" :data-testid="`artifact-view-${item}`" @click="view = item">{{ t(`artifacts.views.${item}`) }}</button>
          <span class="artifacts-gap" />
          <button
            v-if="view === 'preview'"
            type="button"
            class="artifacts-chip artifacts-chip--comment"
            :aria-pressed="pinMode"
            data-testid="artifact-comment-mode"
            @click="pinMode = !pinMode"
          >{{ pinMode ? t('artifacts.notes.commentOn') : t('artifacts.notes.comment') }}</button>
          <template v-if="view === 'preview' && artifactType?.stack === 'react'">
            <button v-for="w in ([390, 768, 0] as const)" :key="w" type="button" class="artifacts-chip" :aria-pressed="width === w" @click="width = w">{{ t(`artifacts.widths.w${w}`) }}</button>
          </template>
        </div>

        <div v-if="view === 'preview'" class="artifacts-work">
          <div class="artifacts-work__preview">
            <p class="artifacts-muted" role="status" aria-live="polite">{{ pinMode ? t('artifacts.notes.pinHint') : t('artifacts.notes.commentHint') }}</p>
            <p v-if="previewError" class="artifacts-muted" role="alert">{{ previewError }}</p>
            <p v-if="preview?.dataError" class="artifacts-muted" role="status">{{ preview.dataError }}</p>
            <ArtifactFrame
              v-if="preview"
              :key="`${artifact.id}-${artifact.updatedAt}`"
              :preview="preview"
              :title="artifact.title"
              :width="width || undefined"
              :pin-mode="pinMode"
              :pins="pins"
              @drawn="drawn"
              @pin="onPin"
            />
          </div>
          <ArtifactNotes class="artifacts-work__notes" :artifact="artifact" :pending="pending" @changed="onNotes" @cancel-pin="pending = null" @undo="undo" />
        </div>

        <div v-else-if="view === 'edit'" class="artifacts-work artifacts-work--edit">
          <div class="artifacts-work__preview">
            <p class="artifacts-muted">{{ t('artifacts.edit.hint') }}</p>
            <ArtifactFrame v-if="handPreview" :preview="handPreview" :title="artifact.title" pickable :selected="picked" @select="id => picked = id" />
            <p v-else class="artifacts-muted" role="status">{{ t('artifacts.edit.cannot') }}</p>
          </div>
          <div v-if="handLayout" class="artifacts-work__notes" data-testid="artifact-hand-edit">
            <WidgetLayoutEditor v-model="handLayout" v-model:selected="picked" :feeds="feeds" />
            <div class="artifacts-save">
              <NInput v-model:value="draft.note" size="small" :placeholder="t('artifacts.notePlaceholder')" :aria-label="t('artifacts.note')" />
              <NButton type="primary" size="small" :loading="busy" :disabled="!handChanged" data-testid="artifact-save-hand" @click="saveHand">{{ t('artifacts.saveVersion') }}</NButton>
              <NButton size="small" :disabled="!handChanged" @click="handLayout = JSON.parse(JSON.stringify(handDraft?.custom))">{{ t('artifacts.edit.discard') }}</NButton>
            </div>
          </div>
        </div>

        <template v-else-if="view === 'code'">
          <label class="artifacts-field artifacts-grow">
            <span>{{ artifactType?.stack === 'widget' ? t('artifacts.widgetJson') : t('artifacts.code') }}</span>
            <NInput v-model:value="draft.content" type="textarea" class="artifacts-code" :autosize="{ minRows: 16, maxRows: 40 }" data-testid="artifact-code" />
          </label>
          <div class="artifacts-save">
            <NInput v-model:value="draft.note" size="small" :placeholder="t('artifacts.notePlaceholder')" :aria-label="t('artifacts.note')" />
            <NButton type="primary" size="small" :loading="busy" :disabled="draft.content === artifact.content" data-testid="artifact-save-code" @click="save('code')">{{ t('artifacts.saveVersion') }}</NButton>
          </div>
        </template>

        <template v-else-if="view === 'data'">
          <p class="artifacts-muted">{{ t('artifacts.dataHint') }}</p>
          <label v-if="feeds.length" class="artifacts-field">
            <span>{{ t('artifacts.feed') }}</span>
            <NSelect v-model:value="draft.feed" size="small" :options="feedOptions" data-testid="artifact-feed" />
          </label>
          <label class="artifacts-field artifacts-grow">
            <span>{{ t('artifacts.data') }}</span>
            <NInput v-model:value="draft.data" type="textarea" class="artifacts-code" :placeholder="artifactType?.sample" :autosize="{ minRows: 10, maxRows: 30 }" data-testid="artifact-data" />
            <span v-if="dataProblem" class="artifacts-muted" role="alert">{{ dataProblem }}</span>
          </label>
          <div class="artifacts-save">
            <NInput v-model:value="draft.note" size="small" :placeholder="t('artifacts.notePlaceholder')" :aria-label="t('artifacts.note')" />
            <NButton type="primary" size="small" :loading="busy" :disabled="!!dataProblem || (draft.data === artifact.data && draft.feed === artifact.feed)" data-testid="artifact-save-data" @click="save('data')">{{ t('artifacts.saveVersion') }}</NButton>
          </div>
        </template>

        <ol v-else class="artifacts-versions" data-testid="artifact-versions">
          <li v-for="v in versionsNewestFirst" :key="v.index">
            <div>
              <strong>{{ t('artifacts.versionN', { n: v.index + 1 }) }}</strong>
              <span class="artifacts-muted"> · {{ v.by === 'agent' ? t('artifacts.byChat') : t('artifacts.byYou') }} · {{ when(v.at) }}</span>
              <p v-if="v.note" class="artifacts-muted">{{ v.note }}</p>
            </div>
            <NButton v-if="v.index !== artifact.versions.length - 1" size="tiny" :data-testid="`artifact-revert-${v.index}`" @click="bringBack(v.index)">{{ t('artifacts.bringBack') }}</NButton>
            <span v-else class="artifacts-badge">{{ t('artifacts.current') }}</span>
          </li>
        </ol>
      </template>
      <div v-else-if="loaded" class="artifacts-intro">
        <h2>{{ t('artifacts.title') }}</h2>
        <p>{{ t('artifacts.intro') }}</p>
      </div>
    </section>

    <section v-else class="artifacts-card artifacts-main" data-theme-surface="card">
      <template v-if="typeDraft && type">
        <header class="artifacts-main__head">
          <h2>{{ type.name }}</h2>
          <span class="artifacts-badge">{{ t(`artifacts.stacks.${type.stack}`) }}</span>
          <div class="artifacts-main__actions">
            <NButton size="small" data-testid="artifact-type-try" @click="tryType">{{ t('artifacts.tryType') }}</NButton>
            <NPopconfirm v-if="canEditTypes && (type.edited || !type.builtIn)" @positive-click="resetOrDeleteType">
              <template #trigger>
                <NButton size="small" data-testid="artifact-type-reset">{{ type.builtIn ? t('artifacts.resetType') : t('artifacts.removeType') }}</NButton>
              </template>
              {{ type.builtIn ? t('artifacts.resetConfirm', { name: type.name }) : t('artifacts.removeTypeConfirm', { name: type.name }) }}
            </NPopconfirm>
          </div>
        </header>
        <p class="artifacts-muted">{{ t('artifacts.typeHint') }}</p>
        <fieldset class="artifacts-form" :disabled="!canEditTypes">
          <p v-if="!canEditTypes" class="artifacts-muted" role="status">{{ t('artifacts.readOnly') }}</p>
          <label class="artifacts-field">
            <span>{{ t('artifacts.fields.name') }}</span>
            <NInput v-model:value="typeDraft.name" size="small" :maxlength="40" :disabled="!canEditTypes" data-testid="artifact-type-name" />
          </label>
          <label class="artifacts-field">
            <span>{{ t('artifacts.fields.about') }}</span>
            <NInput v-model:value="typeDraft.about" size="small" :maxlength="200" :disabled="!canEditTypes" data-testid="artifact-type-about" />
          </label>
          <label class="artifacts-field">
            <span>{{ t('artifacts.fields.stack') }}</span>
            <NSelect v-model:value="typeDraft.stack" size="small" :options="stackOptions" :disabled="!canEditTypes || type.builtIn" />
          </label>
          <label class="artifacts-field">
            <span>{{ t('artifacts.fields.rules') }}</span>
            <NInput v-model:value="typeDraft.rules" type="textarea" class="artifacts-code" :autosize="{ minRows: 6, maxRows: 24 }" :disabled="!canEditTypes" data-testid="artifact-type-rules" />
          </label>
          <label class="artifacts-field">
            <span>{{ t('artifacts.fields.sample') }}</span>
            <NInput v-model:value="typeDraft.sample" type="textarea" class="artifacts-code" :autosize="{ minRows: 4, maxRows: 20 }" :disabled="!canEditTypes" data-testid="artifact-type-sample" />
            <span v-if="sampleProblem" class="artifacts-muted" role="alert">{{ sampleProblem }}</span>
          </label>
          <label class="artifacts-field">
            <span>{{ t('artifacts.fields.starter') }}</span>
            <NInput v-model:value="typeDraft.starter" type="textarea" class="artifacts-code" :autosize="{ minRows: 6, maxRows: 24 }" :disabled="!canEditTypes" />
          </label>
          <div class="artifacts-field">
            <span>{{ t('artifacts.fields.checks') }}</span>
            <NCheckbox v-for="id in typeChecks" :key="id" :checked="typeDraft.checks.includes(id)" :disabled="!canEditTypes" :data-testid="`artifact-type-check-${id}`" @update:checked="(on: boolean) => toggleCheck(id, on)">{{ checkInfo(id)?.about }}</NCheckbox>
            <span class="artifacts-muted">{{ t('artifacts.mustHint') }}</span>
          </div>
          <div v-if="canEditTypes" class="artifacts-save">
            <NButton type="primary" size="small" :loading="busy" :disabled="!!sampleProblem" data-testid="artifact-type-save" @click="saveType">{{ t('artifacts.saveType') }}</NButton>
          </div>
        </fieldset>
      </template>
    </section>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.artifacts-view {
  display: grid;
  grid-template-columns: minmax(200px, 260px) 1fr;
  gap: 12px;
  width: 100%;
  min-width: 0;
  height: 100%;
  min-height: 0;
  padding: 12px 16px 24px;
  overflow: auto;
  color: $text-primary;

  @media (max-width: 760px) {
    grid-template-columns: 1fr;
  }
}

.artifacts-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  padding: 14px;
  background: $bg-card;
  border: var(--border-width, 1px) solid $border-light;
  border-radius: var(--radius-component, 8px);

  h2 {
    margin: 0;
    font-size: 15px;
    font-weight: 600;
  }
}

.artifacts-muted {
  margin: 0;
  color: $text-muted;
  font-size: 12px;
}

.artifacts-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
}

.artifacts-tabs {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  align-items: center;
}

.artifacts-gap {
  flex: 1;
}

.artifacts-chip {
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

.artifacts-work {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(260px, 340px);
  gap: 14px;
  align-items: start;
  min-height: 0;

  @media (max-width: 1100px) {
    grid-template-columns: 1fr;
  }
}

.artifacts-work--edit {
  grid-template-columns: minmax(0, 340px) minmax(0, 1fr);
}

.artifacts-work__preview {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.artifacts-work__notes {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.artifacts-list__item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 10px;
  border: none;
  border-radius: $radius-sm;
  background: transparent;
  color: $text-primary;
  text-align: left;
  cursor: pointer;

  &:hover {
    background: rgba(var(--accent-primary-rgb), 0.08);
  }

  &[aria-current='page'] {
    background: rgba(var(--accent-primary-rgb), 0.14);
    font-weight: 600;
  }

  &:focus-visible {
    outline: 2px solid var(--accent-primary);
    outline-offset: 2px;
  }
}

.artifacts-list__name {
  overflow-wrap: anywhere;
}

.artifacts-main {
  min-height: 0;
}

.artifacts-main__head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.artifacts-title {
  flex: 1;
  min-width: 180px;
}

.artifacts-main__actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.artifacts-badge {
  padding: 2px 8px;
  border: var(--border-width, 1px) solid $border-light;
  border-radius: 999px;
  font-size: 11px;
  color: $text-secondary;
}

.artifacts-link {
  min-height: 32px;
  border: none;
  background: transparent;
  padding: 0 4px;
  font-size: 12px;
  color: var(--accent-primary);
  cursor: pointer;

  &:focus-visible {
    outline: 2px solid var(--accent-primary);
    outline-offset: 2px;
  }
}

.artifacts-checks {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: 12px;

  li {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }

  strong {
    min-width: 64px;
  }

  .is-failed strong {
    color: var(--accent-error, $text-primary);
  }
}

.artifacts-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 13px;
}

.artifacts-grow {
  flex: 1;
}

.artifacts-code :deep(textarea) {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
}

.artifacts-save {
  display: flex;
  gap: 8px;
  align-items: center;
}

.artifacts-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin: 0;
  padding: 0;
  border: 0;
  min-width: 0;
}

.artifacts-versions {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;

  li {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 8px;
    padding: 8px;
    border: var(--border-width, 1px) solid $border-light;
    border-radius: $radius-sm;
  }

  p {
    margin: 4px 0 0;
  }
}

.artifacts-intro p {
  margin: 6px 0 0;
  color: $text-secondary;
  max-width: 60ch;
}
</style>
