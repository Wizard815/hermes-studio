<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { NButton, NInput, NSelect, useMessage } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import {
  addArtifactNote, deleteArtifactNote, fetchArtifact, markArtifactNote, replyArtifactNote, sendArtifactNotes,
} from '@/api/studio/artifacts'
import { fetchSessions } from '@/api/studio/sessions'
import type { PinClick } from '../../../../../shared/artifact-preview'
import type { Artifact, ArtifactComment } from '../../../../../shared/artifacts'

/**
 * Notes on one artifact (docs/artifacts.md): a pin on a spot (from Comment
 * mode on the preview) or an ask about the whole thing. New notes go to the
 * chat that made it in one message; the chat changes the artifact and
 * answers on each note. You reply, mark notes done, or undo its change.
 */
const props = defineProps<{ artifact: Artifact; pending: PinClick | null }>()
const emit = defineEmits<{ changed: [artifact: Artifact]; cancelPin: []; undo: [] }>()
const { t } = useI18n()
const toast = useMessage()

const pinText = ref('')
const askText = ref('')
const replyFor = ref('')
const replyText = ref('')
const busy = ref(false)
const announce = ref('')
const pinBox = ref<InstanceType<typeof NInput> | null>(null)

const notes = computed(() => props.artifact.comments.map((note, i) => ({ ...note, n: i + 1 })))
const fresh = computed(() => props.artifact.comments.filter(c => c.status === 'new').length)
const waiting = computed(() => props.artifact.comments.filter(c => c.status === 'sent').length)

const fail = (error: unknown) => toast.error(error instanceof Error ? error.message : t('artifacts.actionFailed'))

watch(() => props.pending, async next => {
  if (!next) return
  pinText.value = ''
  await nextTick()
  pinBox.value?.focus()
})

// --- The chat to send to: the one that made it, or one of yours ------------------------

const chatChoice = ref('')
const chatOptions = ref<Array<{ value: string; label: string }>>([])
async function loadChats() {
  if (props.artifact.chat || chatOptions.value.length) return
  try {
    const sessions = await fetchSessions(undefined, 40)
    chatOptions.value = sessions.map(s => ({ value: s.id, label: s.title || s.id.slice(0, 8) }))
  } catch { /* the picker just stays empty */ }
}
watch(() => props.artifact.id, () => { chatChoice.value = ''; loadChats() }, { immediate: true })
const needsChat = computed(() => !props.artifact.chat)

// --- Notes ------------------------------------------------------------------------------

async function run(work: () => Promise<{ artifact: Artifact }>, said = '') {
  if (busy.value) return false
  busy.value = true
  try {
    emit('changed', (await work()).artifact)
    if (said) announce.value = said
    return true
  } catch (error) { fail(error); return false } finally { busy.value = false }
}

async function addPin() {
  const pin = props.pending
  if (!pin || !pinText.value.trim()) return
  if (await run(() => addArtifactNote(props.artifact.id, { text: pinText.value, x: pin.x, y: pin.y, target: pin.target }), t('artifacts.notes.added'))) {
    pinText.value = ''
    emit('cancelPin')
  }
}

async function send(): Promise<boolean> {
  if (needsChat.value && !chatChoice.value) { toast.warning(t('artifacts.notes.noChat')); return false }
  const ok = await run(() => sendArtifactNotes(props.artifact.id, chatChoice.value || undefined), t('artifacts.notes.sent'))
  if (ok) poll()
  return ok
}

/** The ask box: a note on the whole artifact, sent at once with any other new notes. */
async function ask() {
  if (!askText.value.trim()) return
  if (needsChat.value && !chatChoice.value) { toast.warning(t('artifacts.notes.noChat')); return }
  if (!await run(() => addArtifactNote(props.artifact.id, { text: askText.value, spot: false }))) return
  askText.value = ''
  await send()
}

async function reply(note: ArtifactComment) {
  if (!replyText.value.trim()) return
  if (await run(() => replyArtifactNote(props.artifact.id, note.id, replyText.value), t('artifacts.notes.added'))) {
    replyText.value = ''
    replyFor.value = ''
  }
}

const mark = (note: ArtifactComment, done: boolean) => run(() => markArtifactNote(props.artifact.id, note.id, done))
const remove = (note: ArtifactComment) => run(() => deleteArtifactNote(props.artifact.id, note.id))

// --- Waiting for the chat: look again every few seconds while a note is Sent ------------

let timer: ReturnType<typeof setTimeout> | null = null
let until = 0
function stopPolling() { if (timer) clearTimeout(timer); timer = null }
function poll() {
  stopPolling()
  until = Date.now() + 10 * 60_000
  const tick = async () => {
    timer = null
    try {
      const { artifact } = await fetchArtifact(props.artifact.id)
      const before = props.artifact.comments.filter(c => c.status === 'sent').length
      emit('changed', artifact)
      const after = artifact.comments.filter(c => c.status === 'sent').length
      if (after < before) announce.value = t('artifacts.notes.answered')
      if (!after) return
    } catch { /* try again next tick */ }
    if (Date.now() < until) timer = setTimeout(tick, 6000)
  }
  timer = setTimeout(tick, 4000)
}
watch(() => props.artifact.id, () => { stopPolling(); if (waiting.value) poll() }, { immediate: true })
onBeforeUnmount(stopPolling)

const place = (note: ArtifactComment) => note.spot ? (note.target || t('artifacts.notes.spot')) : t('artifacts.notes.whole')
</script>

<template>
  <section class="artifact-notes" :aria-label="t('artifacts.notes.title')" data-testid="artifact-notes">
    <form v-if="pending" class="artifact-notes__box is-pending" data-testid="artifact-pin-form" @submit.prevent="addPin">
      <label class="artifact-notes__field">
        <span>{{ t('artifacts.notes.noteOn', { target: pending.target || t('artifacts.notes.spot') }) }}</span>
        <NInput
          ref="pinBox"
          v-model:value="pinText"
          type="textarea"
          size="small"
          :maxlength="1000"
          :autosize="{ minRows: 2, maxRows: 6 }"
          :placeholder="t('artifacts.notes.notePlaceholder')"
          data-testid="artifact-pin-text"
          @keydown.enter.ctrl.prevent="addPin"
        />
      </label>
      <div class="artifact-notes__row">
        <NButton size="small" type="primary" attr-type="submit" :disabled="!pinText.trim()" :loading="busy" data-testid="artifact-pin-add">{{ t('artifacts.notes.add') }}</NButton>
        <NButton size="small" data-testid="artifact-pin-cancel" @click="emit('cancelPin')">{{ t('artifacts.notes.cancel') }}</NButton>
      </div>
    </form>

    <form class="artifact-notes__box" data-testid="artifact-ask" @submit.prevent="ask">
      <label class="artifact-notes__field">
        <span>{{ t('artifacts.notes.ask') }}</span>
        <NInput
          v-model:value="askText"
          type="textarea"
          size="small"
          :maxlength="1000"
          :autosize="{ minRows: 2, maxRows: 6 }"
          :placeholder="t('artifacts.notes.askPlaceholder')"
          data-testid="artifact-ask-text"
          @keydown.enter.ctrl.prevent="ask"
        />
      </label>
      <label v-if="needsChat" class="artifact-notes__field">
        <span>{{ t('artifacts.notes.pickChat') }}</span>
        <NSelect v-model:value="chatChoice" size="small" filterable :options="chatOptions" data-testid="artifact-notes-chat" />
        <span class="artifact-notes__muted">{{ t('artifacts.notes.pickHint') }}</span>
      </label>
      <div class="artifact-notes__row">
        <NButton size="small" type="primary" attr-type="submit" :disabled="!askText.trim()" :loading="busy" data-testid="artifact-ask-send">{{ t('artifacts.notes.askSend') }}</NButton>
        <NButton v-if="artifact.versions.length > 1" size="small" data-testid="artifact-undo" @click="emit('undo')">{{ t('artifacts.notes.undo') }}</NButton>
      </div>
    </form>

    <p class="artifact-notes__muted" role="status" aria-live="polite" data-testid="artifact-notes-status">
      <template v-if="waiting">{{ t('artifacts.notes.waiting', { n: waiting }, waiting) }}</template>
      <template v-else>{{ announce }}</template>
    </p>

    <h3 class="artifact-notes__head">{{ t('artifacts.notes.title') }}</h3>
    <p v-if="!notes.length" class="artifact-notes__muted">{{ t('artifacts.notes.none') }}</p>
    <ol v-else class="artifact-notes__list" data-testid="artifact-notes-list">
      <li v-for="note in notes" :key="note.id" :class="{ 'is-done': note.status === 'done' }" data-testid="artifact-note">
        <div class="artifact-notes__top">
          <span class="artifact-notes__n" :aria-label="t('artifacts.notes.pinN', { n: note.n })">{{ note.n }}</span>
          <span class="artifact-notes__place">{{ place(note) }}</span>
          <span class="artifact-notes__status" :data-status="note.status" data-testid="artifact-note-status">{{ t(`artifacts.notes.status.${note.status}`) }}</span>
        </div>
        <p class="artifact-notes__text">{{ note.text }}</p>
        <ul v-if="note.replies.length" class="artifact-notes__replies">
          <li v-for="(r, i) in note.replies" :key="i" :data-by="r.by">
            <strong>{{ r.by === 'agent' ? t('artifacts.notes.chat') : t('artifacts.notes.you') }}:</strong> {{ r.text }}
          </li>
        </ul>
        <form v-if="replyFor === note.id" class="artifact-notes__row" @submit.prevent="reply(note)">
          <NInput v-model:value="replyText" size="small" :maxlength="1000" :placeholder="t('artifacts.notes.replyPlaceholder')" :aria-label="t('artifacts.notes.reply')" data-testid="artifact-reply-text" />
          <NButton size="small" type="primary" attr-type="submit" :disabled="!replyText.trim()" data-testid="artifact-reply-add">{{ t('artifacts.notes.replySend') }}</NButton>
        </form>
        <div class="artifact-notes__row">
          <button v-if="replyFor !== note.id" type="button" class="artifact-notes__link" @click="replyFor = note.id; replyText = ''">{{ t('artifacts.notes.reply') }}</button>
          <button type="button" class="artifact-notes__link" data-testid="artifact-note-done" @click="mark(note, note.status !== 'done')">{{ note.status === 'done' ? t('artifacts.notes.reopen') : t('artifacts.notes.done') }}</button>
          <button type="button" class="artifact-notes__link" :aria-label="t('artifacts.notes.removeLabel', { n: note.n })" @click="remove(note)">{{ t('artifacts.notes.remove') }}</button>
        </div>
      </li>
    </ol>
    <div v-if="fresh" class="artifact-notes__row">
      <NButton size="small" type="primary" :loading="busy" data-testid="artifact-notes-send" @click="send">{{ t('artifacts.notes.send', { n: fresh }, fresh) }}</NButton>
    </div>
  </section>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.artifact-notes {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  font-size: 13px;
}

.artifact-notes__box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border: var(--border-width, 1px) solid $border-light;
  border-radius: var(--radius-component, 8px);

  &.is-pending {
    border-color: var(--accent-primary);
  }
}

.artifact-notes__field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.artifact-notes__row {
  display: flex;
  gap: 6px;
  align-items: center;
  flex-wrap: wrap;
}

.artifact-notes__grow {
  flex: 1;
}

.artifact-notes__muted {
  margin: 0;
  font-size: 12px;
  color: $text-muted;
}

.artifact-notes__head {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
}

.artifact-notes__list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;

  > li {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 8px;
    border: var(--border-width, 1px) solid $border-light;
    border-radius: $radius-sm;
  }

  > li.is-done {
    opacity: 0.7;
  }
}

.artifact-notes__top {
  display: flex;
  gap: 6px;
  align-items: center;
  flex-wrap: wrap;
}

.artifact-notes__n {
  display: inline-grid;
  place-items: center;
  min-width: 22px;
  height: 22px;
  border-radius: 50% 50% 50% 0;
  background: var(--accent-primary);
  color: var(--text-on-accent);
  font-size: 11px;
  font-weight: 700;
}

.artifact-notes__place {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
  color: $text-secondary;
  font-size: 12px;
}

.artifact-notes__status {
  padding: 1px 8px;
  border: var(--border-width, 1px) solid $border-light;
  border-radius: 999px;
  font-size: 11px;
  color: $text-secondary;

  &[data-status='answered'] {
    border-color: var(--accent-primary);
    color: $text-primary;
  }
}

.artifact-notes__text {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.artifact-notes__replies {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 0 0 0 10px;
  list-style: none;
  border-left: 2px solid $border-light;
  font-size: 12px;

  li {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
}

.artifact-notes__link {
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
</style>
