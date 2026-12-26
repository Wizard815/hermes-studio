<script setup lang="ts">
import { ref, watch } from 'vue'
import { NButton, NInput, NModal, useMessage } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import { addChatPr, fetchChatPrs, removeChatPr, type ChatPr } from '@/api/studio/chat-prs'

/**
 * Chat menu → Pull requests (docs/chat-prs.md): the pull requests this chat
 * opened, across any repo, with their live state.
 */
const props = defineProps<{ show: boolean; sessionId: string | null }>()
const emit = defineEmits<{ 'update:show': [value: boolean] }>()
const { t } = useI18n()
const toast = useMessage()

const prs = ref<ChatPr[]>([])
const link = ref('')
const loaded = ref(false)
const busy = ref(false)

watch(() => [props.show, props.sessionId] as const, async ([show, id]) => {
  if (!show || !id) return
  loaded.value = false
  prs.value = []
  link.value = ''
  try {
    const list = await fetchChatPrs(id)
    if (props.sessionId !== id) return
    prs.value = list
    loaded.value = true
  } catch (error: any) { toast.error(error?.message || t('chatPrs.loadFailed')) }
}, { immediate: true })

async function change(action: () => Promise<ChatPr[]>) {
  if (busy.value) return
  busy.value = true
  try { prs.value = await action() } catch (error: any) { toast.error(error?.message || t('chatPrs.saveFailed')) } finally { busy.value = false }
}

function add() {
  const id = props.sessionId
  const url = link.value.trim()
  if (!id || !url) return
  void change(async () => { const list = await addChatPr(id, url); link.value = ''; return list })
}

function remove(url: string) {
  const id = props.sessionId
  if (id) void change(() => removeChatPr(id, url))
}

function name(url: string) {
  const match = /\/([\w.-]+\/[\w.-]+)\/(?:-\/)?(?:pull|pulls|merge_requests)\/(\d+)$/.exec(url)
  return match ? `${match[1]} #${match[2]}` : url
}

function words(pr: ChatPr): string {
  const status = pr.status
  if (!status) return ''
  if ('error' in status) return t('projects.board.prError', { error: status.error })
  const parts = [t(`projects.board.prState.${status.state}`)]
  if (status.state === 'open' || status.state === 'draft') {
    if (status.checks !== 'none') parts.push(t(`projects.board.checks.${status.checks}`))
    if (status.mergeable === 'dirty') parts.push(t('projects.board.conflicts'))
  }
  return parts.join(' · ')
}

const title = (pr: ChatPr) => (pr.status && !('error' in pr.status) ? pr.status.title : '')
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    class="chat-prs-modal"
    :title="t('chatPrs.menu')"
    :bordered="false"
    data-testid="chat-prs-modal"
    @update:show="value => emit('update:show', value)"
  >
    <p class="chat-prs-modal__hint">{{ t('chatPrs.hint') }}</p>
    <p v-if="loaded && !prs.length" class="chat-prs-modal__hint">{{ t('chatPrs.empty') }}</p>
    <ul class="chat-prs-modal__list">
      <li v-for="pr in prs" :key="pr.url" class="chat-prs-modal__row" data-testid="chat-pr">
        <div class="chat-prs-modal__text">
          <a :href="pr.url" target="_blank" rel="noopener noreferrer">{{ name(pr.url) }}</a>
          <span v-if="title(pr)" class="chat-prs-modal__title">{{ title(pr) }}</span>
          <span v-if="words(pr)" class="chat-prs-modal__state">{{ words(pr) }}</span>
        </div>
        <NButton size="small" quaternary :disabled="busy" :aria-label="t('chatPrs.remove')" :title="t('chatPrs.remove')" data-testid="chat-pr-remove" @click="remove(pr.url)">✕</NButton>
      </li>
    </ul>
    <template #footer>
      <div class="chat-prs-modal__footer">
        <NInput v-model:value="link" size="small" :placeholder="t('chatPrs.placeholder')" :aria-label="t('chatPrs.link')" data-testid="chat-pr-link" @keydown.enter="add" />
        <NButton size="small" type="primary" :loading="busy" :disabled="!loaded || !link.trim()" data-testid="chat-pr-add" @click="add">{{ t('chatPrs.add') }}</NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.chat-prs-modal__hint {
  margin: 0 0 12px;
  color: $text-secondary;
  font-size: 13px;
}

.chat-prs-modal__list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.chat-prs-modal__row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 0;
  border-bottom: var(--border-width, 1px) solid $border-light;
}

.chat-prs-modal__text {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  overflow-wrap: anywhere;
}

.chat-prs-modal__text a {
  color: $text-primary;
  font-weight: 600;
  text-decoration: underline;
}

.chat-prs-modal__title {
  font-size: 13px;
}

.chat-prs-modal__state {
  color: $text-muted;
  font-size: 12px;
}

.chat-prs-modal__footer {
  display: flex;
  gap: 8px;
}
</style>

<style lang="scss">
.chat-prs-modal {
  width: min(620px, calc(100vw - 32px));
}
</style>
