<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { NButton, NInput, NModal, useMessage } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import { deleteChatNote, fetchChatNotes, setChatNote, type ChatNotesResult } from '@/api/studio/chat-notes'

/**
 * Chat menu → Chat notes (docs/chat-notes.md): a few short labelled notes
 * pinned to this chat's prompt. The chat's agent can change them too, so the
 * box loads them fresh each time it opens.
 */
const props = defineProps<{ show: boolean; sessionId: string | null }>()
const emit = defineEmits<{ 'update:show': [value: boolean] }>()
const { t } = useI18n()
const toast = useMessage()

interface Draft { key: number; original: string; label: string; value: string; byAgent: boolean }
const drafts = ref<Draft[]>([])
const limits = ref<ChatNotesResult['limits']>({ notes: 8, value: 2000, total: 6000 })
const loaded = ref(false)
const saving = ref(false)
let nextKey = 1

function apply(result: ChatNotesResult) {
  limits.value = result.limits
  drafts.value = result.notes.map(note => ({ key: nextKey++, original: note.label, label: note.label, value: note.value, byAgent: note.by === 'agent' }))
}

watch(() => [props.show, props.sessionId] as const, async ([show, id]) => {
  if (!show || !id) return
  loaded.value = false
  drafts.value = []
  try { apply(await fetchChatNotes(id)); loaded.value = true } catch (error: any) { toast.error(error?.message || t('chatNotes.loadFailed')) }
}, { immediate: true })

const canAdd = computed(() => loaded.value && drafts.value.length < limits.value.notes)

function add() {
  if (!canAdd.value) return
  drafts.value.push({ key: nextKey++, original: '', label: drafts.value.length ? '' : 'rules', value: '', byAgent: false })
}

function remove(key: number) {
  drafts.value = drafts.value.filter(draft => draft.key !== key)
}

/** Deletes what was removed or renamed, then sets every note that is left. */
async function save() {
  const id = props.sessionId
  if (!id || saving.value) return
  saving.value = true
  try {
    const keep = drafts.value.filter(draft => draft.label.trim() && draft.value.trim())
    const kept = new Set(keep.map(draft => draft.label.trim().toLowerCase()))
    const current = await fetchChatNotes(id)
    for (const note of current.notes) {
      if (!kept.has(note.label.toLowerCase())) await deleteChatNote(id, note.label)
    }
    let result: ChatNotesResult | null = null
    for (const draft of keep) {
      const before = current.notes.find(note => note.label.toLowerCase() === draft.label.trim().toLowerCase())
      if (before && before.value === draft.value.trim()) continue
      result = await setChatNote(id, draft.label.trim(), draft.value)
    }
    apply(result ?? await fetchChatNotes(id))
    toast.success(t('chatNotes.saved'))
    emit('update:show', false)
  } catch (error: any) {
    toast.error(error?.message || t('chatNotes.saveFailed'))
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    class="chat-notes-modal"
    :title="t('chatNotes.menu')"
    :bordered="false"
    data-testid="chat-notes-modal"
    @update:show="value => emit('update:show', value)"
  >
    <p class="chat-notes-modal__hint">{{ t('chatNotes.hint') }}</p>
    <p v-if="loaded && !drafts.length" class="chat-notes-modal__empty">{{ t('chatNotes.empty') }}</p>
    <div v-for="draft in drafts" :key="draft.key" class="chat-notes-modal__note" data-testid="chat-note">
      <div class="chat-notes-modal__head">
        <NInput
          v-model:value="draft.label"
          size="small"
          :maxlength="40"
          :placeholder="t('chatNotes.labelPlaceholder')"
          :aria-label="t('chatNotes.label')"
          class="chat-notes-modal__label"
          data-testid="chat-note-label"
        />
        <span v-if="draft.byAgent" class="chat-notes-modal__by">{{ t('chatNotes.byAgent') }}</span>
        <NButton size="small" quaternary :aria-label="t('chatNotes.remove')" :title="t('chatNotes.remove')" @click="remove(draft.key)">✕</NButton>
      </div>
      <NInput
        v-model:value="draft.value"
        type="textarea"
        :autosize="{ minRows: 2, maxRows: 8 }"
        :maxlength="limits.value"
        show-count
        :placeholder="t('chatNotes.valuePlaceholder')"
        :aria-label="t('chatNotes.value')"
        data-testid="chat-note-value"
      />
    </div>
    <p class="chat-notes-modal__limits">{{ t('chatNotes.limits', { notes: limits.notes, value: limits.value }) }}</p>
    <template #footer>
      <div class="chat-notes-modal__footer">
        <NButton size="small" :disabled="!canAdd" data-testid="chat-note-add" @click="add">{{ t('chatNotes.add') }}</NButton>
        <NButton size="small" type="primary" :loading="saving" :disabled="!loaded" data-testid="chat-notes-save" @click="save">{{ t('chatNotes.save') }}</NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.chat-notes-modal__hint,
.chat-notes-modal__empty {
  margin: 0 0 12px;
  color: $text-secondary;
  font-size: 13px;
}

.chat-notes-modal__note {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 0;
  border-bottom: var(--border-width, 1px) solid $border-light;
}

.chat-notes-modal__head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.chat-notes-modal__label {
  max-width: 220px;
}

.chat-notes-modal__by {
  flex: 1;
  color: $text-muted;
  font-size: 12px;
}

.chat-notes-modal__limits {
  margin: 10px 0 0;
  color: $text-muted;
  font-size: 12px;
}

.chat-notes-modal__footer {
  display: flex;
  justify-content: space-between;
  gap: 8px;
}
</style>

<style lang="scss">
.chat-notes-modal {
  width: min(620px, calc(100vw - 32px));
}
</style>
