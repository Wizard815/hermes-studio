<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { NButton, NModal, NSelect, useMessage } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import { fetchChatBoard, fetchChatBoards, removeBoardCard, updateBoardCard, type BoardCard, type BoardStage, type BoardView } from '@/api/studio/chat-board'

/**
 * Chat list ⋯ → Chat board (docs/chat-board.md): the kanban board a person's
 * chats share. One lane per chat; the chats keep their own lanes with the
 * board tool, and the person sees all of it here, filters to one chat, moves
 * or removes cards, and opens a chat from its card.
 */
const props = defineProps<{ show: boolean }>()
const emit = defineEmits<{ 'update:show': [value: boolean]; open: [sessionId: string] }>()
const { t } = useI18n()
const toast = useMessage()

const STAGES: BoardStage[] = ['owner', 'waiting', 'doing', 'next', 'done']
const view = ref<BoardView | null>(null)
const boards = ref<Array<{ name: string; cards: number }>>([])
const board = ref('main')
const lane = ref<string | null>(null)
const loading = ref(false)

async function load() {
  loading.value = true
  try {
    const [next, list] = await Promise.all([fetchChatBoard(board.value), fetchChatBoards()])
    view.value = next
    boards.value = list.boards
    if (lane.value && !next.lanes.some(item => item.chat === lane.value)) lane.value = null
  } catch (error: any) {
    toast.error(error?.message || t('chatBoard.loadFailed'))
  } finally {
    loading.value = false
  }
}

watch(() => props.show, show => { if (show) void load() }, { immediate: true })
watch(board, () => { if (props.show) void load() })

const boardOptions = computed(() => boards.value.map(item => ({ label: `${item.name} (${item.cards})`, value: item.name })))
const stageOptions = computed(() => STAGES.map(stage => ({ label: t(`chatBoard.stages.${stage}`), value: stage })))

interface ShownCard extends BoardCard { lane: string; laneTitle: string }
const columns = computed(() => {
  const byStage = new Map<BoardStage, ShownCard[]>(STAGES.map(stage => [stage, []]))
  for (const item of view.value?.lanes ?? []) {
    if (lane.value && item.chat !== lane.value) continue
    for (const card of item.cards) byStage.get(card.stage)?.push({ ...card, lane: item.chat, laneTitle: item.title })
  }
  return STAGES.map(stage => ({ stage, cards: byStage.get(stage)! }))
})

async function move(card: ShownCard, stage: BoardStage) {
  try { await updateBoardCard(card.id, { stage }); await load() } catch (error: any) { toast.error(error?.message || t('chatBoard.saveFailed')) }
}

async function remove(card: ShownCard) {
  try { await removeBoardCard(card.id); await load() } catch (error: any) { toast.error(error?.message || t('chatBoard.saveFailed')) }
}

function open(sessionId: string) {
  emit('open', sessionId)
  emit('update:show', false)
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    class="chat-board-modal"
    :title="t('chatBoard.title')"
    :bordered="false"
    data-testid="chat-board-modal"
    @update:show="value => emit('update:show', value)"
  >
    <p class="chat-board__hint">{{ t('chatBoard.hint') }}</p>
    <div class="chat-board__bar">
      <NSelect
        v-if="boards.length > 1"
        v-model:value="board"
        size="small"
        :options="boardOptions"
        :aria-label="t('chatBoard.board')"
        class="chat-board__select"
      />
      <div class="chat-board__lanes" role="group" :aria-label="t('chatBoard.allChats')">
        <button type="button" class="chat-board__chip" :aria-pressed="lane === null" data-testid="chat-board-lane-all" @click="lane = null">{{ t('chatBoard.allChats') }}</button>
        <button
          v-for="item in view?.lanes ?? []"
          :key="item.chat"
          type="button"
          class="chat-board__chip"
          :aria-pressed="lane === item.chat"
          data-testid="chat-board-lane"
          @click="lane = lane === item.chat ? null : item.chat"
        >
          {{ item.title }} <span class="chat-board__count">{{ item.cards.length }}</span>
        </button>
      </div>
      <NButton size="small" quaternary :loading="loading" @click="load">{{ t('chatBoard.refresh') }}</NButton>
    </div>
    <p v-if="view && !view.cards" class="chat-board__empty">{{ t('chatBoard.empty') }}</p>
    <div v-else class="chat-board__columns">
      <section v-for="column in columns" :key="column.stage" class="chat-board__column" :data-testid="`chat-board-column-${column.stage}`">
        <h3 class="chat-board__heading">{{ t(`chatBoard.stages.${column.stage}`) }} <span class="chat-board__count">{{ column.cards.length }}</span></h3>
        <article v-for="card in column.cards" :key="card.id" class="chat-board__card" data-testid="chat-board-card">
          <button type="button" class="chat-board__lane-link" :title="t('chatBoard.openChat')" @click="open(card.lane)">{{ card.laneTitle }}</button>
          <div class="chat-board__card-title">{{ card.title }}</div>
          <button v-if="card.waiting_on" type="button" class="chat-board__waiting" @click="open(card.waiting_on)">
            → {{ t('chatBoard.waitingOn', { chat: card.waiting_on_title || card.waiting_on }) }}
          </button>
          <p v-if="card.detail" class="chat-board__detail">{{ card.detail }}</p>
          <div class="chat-board__card-actions">
            <NSelect
              size="tiny"
              :value="card.stage"
              :options="stageOptions"
              :aria-label="t('chatBoard.moveTo')"
              class="chat-board__stage"
              @update:value="(stage: BoardStage) => move(card, stage)"
            />
            <span v-if="card.updated_by === 'person'" class="chat-board__by">{{ t('chatBoard.byPerson') }}</span>
            <NButton size="tiny" quaternary :aria-label="t('chatBoard.remove')" :title="t('chatBoard.remove')" @click="remove(card)">✕</NButton>
          </div>
        </article>
      </section>
    </div>
  </NModal>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.chat-board__hint,
.chat-board__empty {
  margin: 0 0 12px;
  color: $text-secondary;
  font-size: 13px;
}

.chat-board__bar {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
  flex-wrap: wrap;
}

.chat-board__select {
  width: 180px;
}

.chat-board__lanes {
  display: flex;
  gap: 6px;
  flex: 1;
  flex-wrap: wrap;
}

.chat-board__chip {
  border: var(--border-width, 1px) solid $border-light;
  background: transparent;
  color: $text-secondary;
  border-radius: 999px;
  padding: 4px 10px;
  font-size: 12px;
  cursor: pointer;

  &[aria-pressed='true'] {
    border-color: var(--accent-primary);
    color: $text-primary;
    font-weight: 600;
  }
}

.chat-board__count {
  color: $text-muted;
  font-weight: 400;
}

.chat-board__columns {
  display: grid;
  grid-template-columns: repeat(5, minmax(180px, 1fr));
  gap: 10px;
  overflow-x: auto;
}

.chat-board__column {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.chat-board__heading {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
}

.chat-board__card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px;
  border: var(--border-width, 1px) solid $border-light;
  border-radius: $radius-sm;
}

.chat-board__lane-link,
.chat-board__waiting {
  align-self: flex-start;
  border: none;
  background: transparent;
  padding: 0;
  font-size: 11px;
  color: $text-muted;
  cursor: pointer;
  text-align: left;

  &:hover {
    color: var(--accent-primary);
  }
}

.chat-board__card-title {
  font-size: 13px;
  overflow-wrap: anywhere;
}

.chat-board__detail {
  margin: 0;
  font-size: 12px;
  color: $text-secondary;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 120px;
  overflow: auto;
}

.chat-board__card-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.chat-board__stage {
  width: 130px;
}

.chat-board__by {
  flex: 1;
  font-size: 11px;
  color: $text-muted;
}
</style>

<style lang="scss">
.chat-board-modal {
  width: min(1280px, calc(100vw - 32px));
}
</style>
