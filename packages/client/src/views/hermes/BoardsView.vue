<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NButton, NInput, NModal, NPopconfirm, NSelect, useMessage } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import {
  createChatBoard, deleteChatBoard, editChatBoard, fetchBoardChats, fetchChatBoard, fetchChatBoards, removeBoardCard, updateBoardCard,
  type BoardCard, type BoardStage, type BoardSummary, type BoardView,
} from '@/api/studio/chat-board'
import { listProjects, type Project } from '@/api/studio/projects'
import ProjectBoard from '@/components/hermes/chat/ProjectBoard.vue'

/**
 * Sidebar → Boards (docs/chat-board.md): the boards you make and put chats
 * on, and each project's board, in one place. Only chats you put on a board
 * can use it; each keeps its own lane. A project's board is its Board tab.
 */
const { t } = useI18n()
const toast = useMessage()
const route = useRoute()
const router = useRouter()

const STAGES: BoardStage[] = ['owner', 'waiting', 'doing', 'next', 'done']
const boards = ref<BoardSummary[]>([])
const projects = ref<Project[]>([])
/** "board:<id>" or "project:<id>", kept in the address (?open=). */
const selected = ref<string>(String(route.query.open || ''))
const view = ref<BoardView | null>(null)
const lane = ref<string | null>(null)
const loading = ref(false)

const project = computed(() => selected.value.startsWith('project:') ? projects.value.find(item => item.id === selected.value.slice(8)) ?? null : null)
const board = computed(() => selected.value.startsWith('board:') ? boards.value.find(item => item.id === selected.value.slice(6)) ?? null : null)
/** All chats: every chat on none of the person's boards, minus the ones taken off. */
const isAll = computed(() => board.value?.kind === 'all')

/** Chat boards can be switched off (Projects → Coordination); project boards stay. */
const boardsOff = ref(false)

async function loadLists() {
  try {
    const [list, found] = await Promise.all([
      fetchChatBoards().then(result => { boardsOff.value = false; return result }).catch((error: any) => {
        if (/switched off/i.test(String(error?.message || ''))) { boardsOff.value = true; return { boards: [] as typeof boards.value } }
        throw error
      }),
      listProjects().catch(() => [] as Project[]),
    ])
    boards.value = list.boards
    projects.value = found
    if (!selected.value && list.boards[0]) selected.value = `board:${list.boards[0].id}`
    if (!selected.value && boardsOff.value && found[0]) selected.value = `project:${found[0].id}`
  } catch (error: any) {
    toast.error(error?.message || t('chatBoard.loadFailed'))
  }
}

async function loadBoard() {
  if (!board.value) { view.value = null; return }
  loading.value = true
  try {
    view.value = await fetchChatBoard(board.value.id)
    if (lane.value && !view.value.lanes.some(item => item.chat === lane.value)) lane.value = null
  } catch (error: any) {
    toast.error(error?.message || t('chatBoard.loadFailed'))
  } finally {
    loading.value = false
  }
}

onMounted(async () => { await loadLists(); await loadBoard() })
watch(selected, value => {
  lane.value = null
  void router.replace({ query: { ...route.query, open: value || undefined } })
  void loadBoard()
})

interface ShownCard extends BoardCard { lane: string; laneTitle: string }
const columns = computed(() => {
  const byStage = new Map<BoardStage, ShownCard[]>(STAGES.map(stage => [stage, []]))
  for (const item of view.value?.lanes ?? []) {
    if (lane.value && item.chat !== lane.value) continue
    for (const card of item.cards) byStage.get(card.stage)?.push({ ...card, lane: item.chat, laneTitle: item.title })
  }
  return STAGES.map(stage => ({ stage, cards: byStage.get(stage)! }))
})
const stageOptions = computed(() => STAGES.map(stage => ({ label: t(`chatBoard.stages.${stage}`), value: stage })))

async function change(work: () => Promise<unknown>) {
  try { await work(); await loadBoard(); await loadLists() } catch (error: any) { toast.error(error?.message || t('chatBoard.saveFailed')) }
}
const move = (card: ShownCard, stage: BoardStage) => change(() => updateBoardCard(card.id, { stage }))
const remove = (card: ShownCard) => change(() => removeBoardCard(card.id))
const openChat = (sessionId: string) => router.push({ name: 'hermes.session', params: { sessionId } })

// New board / Edit board
const editing = ref<'new' | 'edit' | null>(null)
const formName = ref('')
const formChats = ref<string[]>([])
const chatOptions = ref<Array<{ label: string; value: string }>>([])
const saving = ref(false)

async function openForm(kind: 'new' | 'edit') {
  editing.value = kind
  formName.value = kind === 'edit' ? board.value?.name ?? '' : ''
  formChats.value = kind === 'edit' ? board.value?.chats.map(chat => chat.id) ?? [] : []
  try {
    const { chats } = await fetchBoardChats()
    // All chats can hold only chats that are on none of the other boards.
    const onBoards = new Set(boards.value.filter(item => item.kind !== 'all').flatMap(item => item.chats.map(chat => chat.id)))
    const known = new Map(chats.filter(chat => !(kind === 'edit' && isAll.value && onBoards.has(chat.id))).map(chat => [chat.id, chat.title]))
    for (const chat of board.value?.chats ?? []) if (!known.has(chat.id)) known.set(chat.id, chat.title)
    chatOptions.value = [...known.entries()].map(([value, label]) => ({ value, label }))
  } catch (error: any) {
    toast.error(error?.message || t('chatBoard.loadFailed'))
  }
}

async function saveForm() {
  if (saving.value || !formName.value.trim()) return
  saving.value = true
  try {
    if (editing.value === 'new') {
      const { board: made } = await createChatBoard(formName.value.trim(), formChats.value)
      await loadLists()
      selected.value = `board:${made.id}`
    } else if (board.value) {
      await editChatBoard(board.value.id, isAll.value ? { chats: formChats.value } : { name: formName.value.trim(), chats: formChats.value })
      await loadLists()
      await loadBoard()
    }
    editing.value = null
  } catch (error: any) {
    toast.error(error?.message || t('chatBoard.saveFailed'))
  } finally {
    saving.value = false
  }
}

async function removeBoard() {
  if (!board.value) return
  try {
    await deleteChatBoard(board.value.id)
    selected.value = ''
    await loadLists()
  } catch (error: any) {
    toast.error(error?.message || t('chatBoard.saveFailed'))
  }
}
</script>

<template>
  <div class="boards-view" data-testid="boards-view">
    <aside class="boards-card boards-list" data-theme-surface="card">
      <div class="boards-list__head">
        <h2>{{ t('chatBoard.yourBoards') }}</h2>
        <NButton v-if="!boardsOff" size="small" data-testid="board-new" @click="openForm('new')">{{ t('chatBoard.newBoard') }}</NButton>
      </div>
      <p v-if="boardsOff" class="boards-muted" role="status" data-testid="boards-off">{{ t('liteCoordinators.boardsOff') }}</p>
      <p v-else-if="!boards.length" class="boards-muted">{{ t('chatBoard.noBoards') }}</p>
      <button
        v-for="item in boards"
        :key="item.id"
        type="button"
        class="boards-list__item"
        :aria-current="selected === `board:${item.id}` ? 'page' : undefined"
        data-testid="board-item"
        @click="selected = `board:${item.id}`"
      >
        <span>{{ item.name }}</span>
        <span class="boards-muted">{{ item.chats.length }} · {{ item.cards }}</span>
      </button>
      <template v-if="projects.length">
        <h2 class="boards-list__projects">{{ t('chatBoard.projects') }}</h2>
        <button
          v-for="item in projects"
          :key="item.id"
          type="button"
          class="boards-list__item"
          :aria-current="selected === `project:${item.id}` ? 'page' : undefined"
          data-testid="board-project"
          @click="selected = `project:${item.id}`"
        >
          <span>{{ item.name }}</span>
        </button>
      </template>
    </aside>

    <section class="boards-card boards-main" data-theme-surface="card">
      <template v-if="board">
        <header class="boards-main__head">
          <h2>{{ board.name }}</h2>
          <div class="boards-main__actions">
            <NButton size="small" quaternary :loading="loading" @click="loadBoard">{{ t('chatBoard.refresh') }}</NButton>
            <NButton size="small" data-testid="board-edit" @click="openForm('edit')">{{ t('chatBoard.editBoard') }}</NButton>
            <NPopconfirm v-if="!isAll" @positive-click="removeBoard">
              <template #trigger><NButton size="small" quaternary>{{ t('chatBoard.deleteBoard') }}</NButton></template>
              {{ t('chatBoard.deleteConfirm') }}
            </NPopconfirm>
          </div>
        </header>
        <p class="boards-muted">{{ isAll ? t('chatBoard.allHint') : t('chatBoard.hint') }}<template v-if="isAll && board.off?.length"> · {{ t('chatBoard.offCount', { n: board.off.length }) }}</template></p>
        <div class="boards-lanes" role="group" :aria-label="t('chatBoard.allChats')">
          <button type="button" class="boards-chip" :aria-pressed="lane === null" @click="lane = null">{{ t('chatBoard.allChats') }}</button>
          <button
            v-for="item in view?.lanes ?? []"
            :key="item.chat"
            type="button"
            class="boards-chip"
            :aria-pressed="lane === item.chat"
            :title="item.member ? item.title : `${item.title} (${t('chatBoard.notOnBoard')})`"
            data-testid="board-lane"
            @click="lane = lane === item.chat ? null : item.chat"
          >
            {{ item.title }} <span class="boards-muted">{{ item.cards.length }}</span>
          </button>
        </div>
        <p v-if="view && !view.cards" class="boards-muted">{{ t('chatBoard.empty') }}</p>
        <div v-else class="boards-columns">
          <section v-for="column in columns" :key="column.stage" class="boards-column" :data-testid="`board-column-${column.stage}`">
            <h3>{{ t(`chatBoard.stages.${column.stage}`) }} <span class="boards-muted">{{ column.cards.length }}</span></h3>
            <article v-for="card in column.cards" :key="card.id" class="boards-item" data-testid="board-card">
              <button type="button" class="boards-link" :title="t('chatBoard.openChat')" @click="openChat(card.lane)">{{ card.laneTitle }}</button>
              <div class="boards-item__title">{{ card.title }}</div>
              <button v-if="card.waiting_on" type="button" class="boards-link" @click="openChat(card.waiting_on)">
                → {{ t('chatBoard.waitingOn', { chat: card.waiting_on_title || card.waiting_on }) }}
              </button>
              <p v-if="card.detail" class="boards-item__detail">{{ card.detail }}</p>
              <div class="boards-item__actions">
                <NSelect size="tiny" :value="card.stage" :options="stageOptions" :aria-label="t('chatBoard.moveTo')" class="boards-item__stage" @update:value="(stage: BoardStage) => move(card, stage)" />
                <span v-if="card.updated_by === 'person'" class="boards-muted boards-item__by">{{ t('chatBoard.byPerson') }}</span>
                <NButton size="tiny" quaternary :aria-label="t('chatBoard.remove')" :title="t('chatBoard.remove')" @click="remove(card)">✕</NButton>
              </div>
            </article>
          </section>
        </div>
      </template>
      <template v-else-if="project">
        <header class="boards-main__head"><h2>{{ project.name }}</h2></header>
        <ProjectBoard :project="project" />
      </template>
      <p v-else class="boards-muted">{{ boards.length ? t('chatBoard.pick') : t('chatBoard.noBoards') }}</p>
    </section>

    <NModal
      :show="editing !== null"
      preset="card"
      class="boards-form"
      :title="editing === 'new' ? t('chatBoard.newBoard') : t('chatBoard.editBoard')"
      :bordered="false"
      data-testid="board-form"
      @update:show="value => { if (!value) editing = null }"
    >
      <label class="boards-field">
        <span>{{ t('chatBoard.name') }}</span>
        <NInput v-model:value="formName" :maxlength="60" :disabled="editing === 'edit' && isAll" :placeholder="t('chatBoard.namePlaceholder')" data-testid="board-form-name" />
      </label>
      <label class="boards-field">
        <span>{{ t('chatBoard.chats') }}</span>
        <NSelect v-model:value="formChats" multiple filterable :options="chatOptions" data-testid="board-form-chats" />
        <span class="boards-muted">{{ t('chatBoard.chatsHint') }}</span>
      </label>
      <template #footer>
        <div class="boards-form__footer">
          <NButton size="small" type="primary" :loading="saving" :disabled="!formName.trim()" data-testid="board-form-save" @click="saveForm">{{ t('chatBoard.save') }}</NButton>
        </div>
      </template>
    </NModal>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.boards-view {
  display: grid;
  grid-template-columns: minmax(200px, 240px) 1fr;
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

.boards-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  padding: 14px;
  background: $bg-card;
  border: var(--border-width, 1px) solid $border-light;
  border-radius: var(--radius-component, 8px);

  h2, h3 {
    margin: 0;
    font-size: 15px;
    font-weight: 600;
  }

  h3 {
    font-size: 13px;
  }
}

.boards-muted {
  margin: 0;
  color: $text-muted;
  font-size: 12px;
}

.boards-list__head,
.boards-main__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.boards-main__actions {
  display: flex;
  gap: 6px;
}

.boards-list__projects {
  margin-top: 8px;
}

.boards-list__item {
  display: flex;
  justify-content: space-between;
  gap: 8px;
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
}

.boards-lanes {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.boards-chip {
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

.boards-columns {
  display: grid;
  grid-template-columns: repeat(5, minmax(180px, 1fr));
  gap: 10px;
  overflow-x: auto;
}

.boards-column {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.boards-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px;
  border: var(--border-width, 1px) solid $border-light;
  border-radius: $radius-sm;
}

.boards-link {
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

.boards-item__title {
  font-size: 13px;
  overflow-wrap: anywhere;
}

.boards-item__detail {
  margin: 0;
  font-size: 12px;
  color: $text-secondary;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 120px;
  overflow: auto;
}

.boards-item__actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.boards-item__stage {
  width: 130px;
}

.boards-item__by {
  flex: 1;
}

.boards-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 12px;
  font-size: 13px;
}

.boards-form__footer {
  display: flex;
  justify-content: flex-end;
}
</style>

<style lang="scss">
.boards-form {
  width: min(560px, calc(100vw - 32px));
}
</style>
