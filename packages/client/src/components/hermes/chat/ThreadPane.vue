<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { NButton, NInput, NSelect, type SelectOption, type SelectGroupOption } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import AgentStatusIcon from '@/components/common/AgentStatusIcon.vue'
import MarkdownRenderer from './MarkdownRenderer.vue'
import ProjectBoard from './ProjectBoard.vue'
import { getDownloadUrl } from '@/api/studio/download'
import { forgetInProject, markThreadSeen, rememberInProject, removeProjectArtifact, type ProjectArtifact, getProject, messageProjectThread, readProjectThread, type Project, type ProjectThread, type ThreadMessage } from '@/api/studio/projects'
import { THREAD_GROUPS, groupThreads, needsSeen, threadDisplayStatus, threadGroup } from './project-groups'

// A project's threads beside its coordinator: one thread's latest messages (read
// and sent through the project API) or, with no thread picked, all of them at a
// glance. The switcher in the header moves between them.
const props = defineProps<{ projectId: string; threadId: string | null; initialThread?: ProjectThread | null }>()
const emit = defineEmits<{ open: [sessionId: string]; close: []; select: [threadId: string | null] }>()
const { t, locale } = useI18n()

const POLL_MS = 3000
const ALL = '__all'
const project = ref<Project | null>(null)
const messages = ref<ThreadMessage[]>([])
const lastWords = ref<Record<string, string>>({})
const draft = ref('')
const sending = ref(false)
const error = ref('')
const listRef = ref<HTMLElement | null>(null)
let timer: ReturnType<typeof setInterval> | null = null
let request = 0

const live = computed<ProjectThread | null>(() => {
  if (!props.threadId) return null
  return project.value?.threads.find(item => item.id === props.threadId)
    ?? (props.initialThread?.id === props.threadId ? props.initialThread : null)
})
const status = computed(() => live.value?.liveStatus ?? 'unknown')
const blocked = computed(() => status.value === 'blocked')
const hasChat = computed(() => !!live.value?.sessionId)
const groups = computed(() => groupThreads(project.value?.threads ?? []))
const openCount = computed(() => (project.value?.threads ?? []).filter(item => !item.resolved).length)

const switcherOptions = computed<Array<SelectOption | SelectGroupOption>>(() => [
  { label: t('projects.pane.allThreads', { n: openCount.value }), value: ALL },
  ...THREAD_GROUPS
    .filter(group => groups.value[group].length)
    .map(group => ({
      type: 'group' as const,
      key: group,
      label: t(`projectStages.groups.${group}`),
      children: groups.value[group].map(item => ({ label: item.title, value: item.id })),
    })),
])

function statusLabel(thread: ProjectThread): string {
  if (thread.liveStatus === 'starting') return t('projects.starting')
  if (isFailed(thread)) return t('projectStages.failed')
  return t(`projectStages.groups.${threadGroup(thread)}`)
}

/** Needs the person because its agent stopped mid-task, not because of a question on screen. */
function isFailed(thread: ProjectThread): boolean {
  return thread.stage === 'needs_you' && thread.liveStatus !== 'blocked'
}

// The person has this thread open: once it has finished, it is reviewed (review → done).
// Checked on every poll, so a thread that finishes while open moves to Done too.
let seenPending = ''
watch(live, thread => {
  if (!thread || !needsSeen(thread) || seenPending === thread.id) return
  seenPending = thread.id
  void markThreadSeen(props.projectId, thread.id)
    .then(updated => {
      const list = project.value?.threads
      const index = list?.findIndex(item => item.id === updated.id) ?? -1
      if (list && index >= 0) list[index] = updated
    })
    .catch(() => undefined)
    .finally(() => { seenPending = '' })
}, { immediate: true })

async function load() {
  const id = ++request
  try {
    const selected = props.threadId
    const [loaded, thread] = await Promise.all([
      getProject(props.projectId),
      selected ? readProjectThread(props.projectId, selected).catch(() => null) : Promise.resolve(null),
    ])
    if (id !== request) return
    project.value = loaded
    error.value = ''
    // The thread was removed (here or elsewhere): show the project's threads instead.
    if (selected && !loaded.threads.some(item => item.id === selected)) {
      emit('select', null)
      return
    }
    if (thread) {
      const grew = thread.messages.length !== messages.value.length || thread.messages.at(-1)?.text !== messages.value.at(-1)?.text
      messages.value = thread.messages
      if (grew) await scrollToEnd()
    } else if (!selected) {
      await loadLastWords(loaded, id)
    }
  } catch (err: any) {
    if (id !== request) return
    // The project itself was removed: nothing left to show.
    if (err?.status === 404) { emit('close'); return }
    error.value = t('projects.failed', { error: err?.message || String(err) })
  }
}

/** Each open thread's last agent message, for the overview (the 30 most recent). */
async function loadLastWords(loaded: Project, id: number) {
  const threads = loaded.threads.filter(item => item.sessionId).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 30)
  const results = await Promise.all(threads.map(item => readProjectThread(loaded.id, item.id, 2).catch(() => null)))
  if (id !== request) return
  const next: Record<string, string> = {}
  threads.forEach((item, index) => {
    const text = results[index]?.messages?.filter(row => row.role !== 'user').at(-1)?.text
    if (text) next[item.id] = text
  })
  lastWords.value = next
}

async function scrollToEnd() {
  await nextTick()
  const list = listRef.value
  if (list) list.scrollTop = list.scrollHeight
}

async function send() {
  const text = draft.value.trim()
  if (!text || sending.value || blocked.value || !props.threadId) return
  sending.value = true
  try {
    await messageProjectThread(props.projectId, props.threadId, text)
    draft.value = ''
    messages.value = [...messages.value, { role: 'user', text }]
    await scrollToEnd()
  } catch (err: any) {
    error.value = t('projects.failed', { error: err?.message || String(err) })
  } finally {
    sending.value = false
  }
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    void send()
  }
}

// The overview, laid out like Claude's project threads: Threads | Context tabs and
// collapsible groups; Resolved starts collapsed.
const tab = ref<'threads' | 'board' | 'context'>('threads')
const collapsed = ref(new Set<string>(['resolved']))
function toggleGroup(group: string) {
  const next = new Set(collapsed.value)
  if (next.has(group)) next.delete(group)
  else next.add(group)
  collapsed.value = next
}

/** The thread's latest line: its last agent message, else its brief. */
function latestLine(item: ProjectThread): string {
  const text = lastWords.value[item.id] || item.brief || ''
  return text.replace(/[#*`>_]/g, '').split('\n').map(line => line.trim()).find(Boolean) || ''
}

/** "now", "5m", "18h", "3d" in the person's language. */
function ago(ms: number): string {
  const minutes = Math.floor((Date.now() - ms) / 60_000)
  const lang = locale.value
  if (minutes < 1) return new Intl.RelativeTimeFormat(lang, { numeric: 'auto' }).format(0, 'second')
  const [value, unit] = minutes < 60 ? [minutes, 'minute'] : minutes < 1440 ? [Math.floor(minutes / 60), 'hour'] : [Math.floor(minutes / 1440), 'day']
  return new Intl.NumberFormat(lang, { style: 'unit', unit, unitDisplay: 'narrow' }).format(value)
}

const memoryDraft = ref('')

/** Links open as they are; files through Studio's download route. */
function artifactHref(item: ProjectArtifact): string {
  return item.kind === 'link' ? item.ref : getDownloadUrl(item.ref, item.ref.split('/').at(-1))
}

function threadTitle(id: string): string {
  return id ? project.value?.threads.find(item => item.id === id)?.title || '' : ''
}

async function removeArtifact(id: string) {
  try {
    await removeProjectArtifact(props.projectId, id)
    await load()
  } catch (err: any) {
    error.value = t('projects.failed', { error: err?.message || String(err) })
  }
}

/** Who saved a memory, in words. */
function memoryBy(by: string): string {
  if (by === 'coordinator') return t('projects.memory.byCoordinator')
  if (by.startsWith('thread ')) return t('projects.memory.byThread', { id: by.slice(7) })
  return t('projects.memory.byPerson')
}

async function remember() {
  const text = memoryDraft.value.trim()
  if (!text) return
  try {
    await rememberInProject(props.projectId, text)
    memoryDraft.value = ''
    await load()
  } catch (err: any) {
    error.value = t('projects.failed', { error: err?.message || String(err) })
  }
}

async function forget(id: string) {
  try {
    await forgetInProject(props.projectId, id)
    await load()
  } catch (err: any) {
    error.value = t('projects.failed', { error: err?.message || String(err) })
  }
}

function pick(value: string) {
  emit('select', value === ALL ? null : value)
}

function tick() {
  if (document.visibilityState === 'visible') void load()
}

watch(() => [props.projectId, props.threadId], () => {
  messages.value = []
  draft.value = ''
  error.value = ''
  void load()
})

onMounted(() => {
  void load()
  timer = setInterval(tick, POLL_MS)
})
onUnmounted(() => {
  if (timer) clearInterval(timer)
  request += 1
})
</script>

<template>
  <aside class="thread-pane" :class="{ 'thread-pane--wide': !threadId && tab === 'board' }" :aria-label="t('projects.pane.label')" data-testid="thread-pane">
    <header class="thread-pane-head">
      <AgentStatusIcon v-if="live" :status="threadDisplayStatus(status)" :live="status !== 'idle' && status !== 'gone'" />
      <div class="thread-pane-title">
        <NSelect
          class="thread-pane-switcher"
          size="small"
          :value="threadId ?? ALL"
          :options="switcherOptions"
          :consistent-menu-width="false"
          :aria-label="t('projects.pane.switch')"
          data-testid="thread-pane-switcher"
          @update:value="pick"
        />
        <span v-if="live" class="thread-pane-meta" :title="live.workspace">{{ live.agent }}<template v-if="live.model"> · {{ live.model }}</template><template v-if="live.branch"> · {{ live.branch }}</template> · {{ statusLabel(live) }}</span>
      </div>
      <NButton v-if="live" size="small" quaternary :disabled="!hasChat" data-testid="thread-pane-open" @click="emit('open', live.sessionId)">
        {{ t('projects.pane.openChat') }}
      </NButton>
      <button type="button" class="thread-pane-close" :aria-label="t('projects.pane.close')" :title="t('projects.pane.close')" data-testid="thread-pane-close" @click="emit('close')">✕</button>
    </header>

    <template v-if="!threadId">
    <div class="thread-pane-tabs" role="tablist">
      <button
        v-for="key in (['threads', 'board', 'context'] as const)"
        :key="key"
        type="button"
        role="tab"
        class="thread-pane-tab"
        :class="{ active: tab === key }"
        :aria-selected="tab === key"
        :data-testid="`thread-pane-tab-${key}`"
        @click="tab = key"
      >{{ t(`projects.tabs.${key}`) }}</button>
    </div>

    <div v-if="tab === 'threads'" class="thread-pane-overview" data-testid="thread-pane-all" role="tabpanel">
      <section v-if="project?.artifacts?.length" class="thread-pane-group" data-testid="thread-pane-artifacts">
        <button
          type="button"
          class="thread-pane-group-title"
          :aria-expanded="!collapsed.has('artifacts')"
          data-testid="thread-pane-group-artifacts"
          @click="toggleGroup('artifacts')"
        >
          {{ t('projects.artifacts.title') }} · {{ project.artifacts.length }}
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="thread-pane-group-chevron" :class="{ open: !collapsed.has('artifacts') }" aria-hidden="true"><polyline points="9 18 15 12 9 6" /></svg>
        </button>
        <template v-if="!collapsed.has('artifacts')">
          <div v-for="item in [...project.artifacts].reverse()" :key="item.id" class="thread-pane-artifact" :data-testid="`thread-pane-artifact-${item.id}`">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path v-if="item.kind === 'link'" d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
              <path v-else d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6" />
            </svg>
            <a class="thread-pane-artifact-title" :href="artifactHref(item)" target="_blank" rel="noopener noreferrer" :title="item.ref">{{ item.title }}</a>
            <span v-if="threadTitle(item.threadId)" class="thread-pane-row-time">{{ t('projects.artifacts.fromThread', { title: threadTitle(item.threadId) }) }}</span>
            <button type="button" class="thread-pane-memory-forget" :aria-label="`${t('projects.artifacts.remove')}: ${item.title}`" :title="t('projects.artifacts.remove')" @click="removeArtifact(item.id)">✕</button>
          </div>
        </template>
      </section>
      <p v-if="project && !project.threads.length" class="thread-pane-note">{{ t('projects.pane.noThreads') }}</p>
      <template v-for="group in THREAD_GROUPS" :key="group">
        <section v-if="groups[group].length" class="thread-pane-group">
          <button
            type="button"
            class="thread-pane-group-title"
            :aria-expanded="!collapsed.has(group)"
            :data-testid="`thread-pane-group-${group}`"
            @click="toggleGroup(group)"
          >
            {{ t(`projectStages.groups.${group}`) }} · {{ groups[group].length }}
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="thread-pane-group-chevron" :class="{ open: !collapsed.has(group) }" aria-hidden="true"><polyline points="9 18 15 12 9 6" /></svg>
          </button>
          <template v-if="!collapsed.has(group)">
            <button
              v-for="item in groups[group]"
              :key="item.id"
              type="button"
              class="thread-pane-row"
              :class="{ 'thread-pane-row--resolved': item.resolved }"
              :data-testid="`thread-pane-card-${item.id}`"
              @click="emit('select', item.id)"
            >
              <AgentStatusIcon class="thread-pane-row-icon" :status="threadDisplayStatus(item.liveStatus)" :live="item.liveStatus !== 'idle' && item.liveStatus !== 'gone'" />
              <span class="thread-pane-row-body">
                <span class="thread-pane-row-head">
                  <span class="thread-pane-row-title">{{ item.title }}</span>
                  <span class="thread-pane-row-time">{{ ago(item.updatedAt) }}</span>
                </span>
                <span v-if="latestLine(item)" class="thread-pane-row-last" :title="lastWords[item.id] || item.brief">{{ latestLine(item) }}</span>
                <span class="thread-pane-row-chips">
                  <span class="thread-pane-chip">{{ item.model ? `${item.agent} · ${item.model}` : item.agent }}</span>
                  <span v-if="item.liveStatus === 'blocked'" class="thread-pane-chip thread-pane-chip--needs">{{ t('projectStages.groups.needsYou') }}</span>
                  <span v-else-if="isFailed(item)" class="thread-pane-chip thread-pane-chip--needs" :title="t('projectStages.failedHint')">{{ t('projectStages.failed') }}</span>
                  <span v-else-if="item.stage === 'review'" class="thread-pane-chip">{{ t('projectStages.groups.review') }}</span>
                  <span v-if="item.branch" class="thread-pane-chip" :title="item.workspace">
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="6" cy="5" r="2" /><circle cx="6" cy="19" r="2" /><circle cx="18" cy="8" r="2" /><path d="M6 7v10M18 10c0 4-6 3-11 7" /></svg>
                    {{ item.branch }}
                  </span>
                </span>
              </span>
            </button>
          </template>
        </section>
      </template>
    </div>

    <ProjectBoard
      v-else-if="tab === 'board' && project"
      :project="project"
      @select="id => { tab = 'threads'; emit('select', id) }"
      @changed="load"
      @error="message => error = message"
    />

    <div v-else-if="project" class="thread-pane-context" data-testid="thread-pane-context" role="tabpanel">
      <dl>
        <dt>{{ t('projects.form.folder') }}</dt>
        <dd><code>{{ project.folder || '—' }}</code></dd>
        <template v-if="project.repo">
          <dt>{{ t('projects.form.repo') }}</dt>
          <dd><code>{{ project.repo }}</code></dd>
        </template>
        <dt>{{ t('projects.form.instructions') }}</dt>
        <dd class="thread-pane-context-text">{{ project.instructions || t('projects.context.noInstructions') }}</dd>
        <dt>{{ t('projects.forge.label') }}</dt>
        <dd data-testid="thread-pane-forge">{{ t(project.forge === 'forge' ? 'projects.forge.home' : project.forge === 'github' ? 'projects.forge.github' : 'projects.forge.follow') }}</dd>
        <dt>{{ t('projects.form.defaultAgent') }}</dt>
        <dd>{{ project.defaultAgent }}</dd>
        <dt>{{ t('projects.context.worktrees') }}</dt>
        <dd>{{ t(project.worktrees !== false ? 'projects.context.on' : 'projects.context.off') }}</dd>
        <dt>{{ t('liteCoordinators.modeLabel') }}</dt>
        <dd data-testid="thread-pane-mode">{{ t(`liteCoordinators.mode.${project.coordinatorMode || 'full'}`) }}</dd>
        <dt>{{ t('projects.context.wake') }}</dt>
        <dd>{{ t(project.wakeCoordinator !== false ? 'projects.context.on' : 'projects.context.off') }}</dd>
        <dt>{{ t('projectStages.autoResolveContext') }}</dt>
        <dd data-testid="thread-pane-auto-resolve">{{ (project.autoResolveDays ?? 3) > 0 ? t('projectStages.days', { n: project.autoResolveDays ?? 3 }) : t('projectStages.never') }}</dd>
        <template v-if="project.defaultModel">
          <dt>{{ t('projects.form.defaultModel') }}</dt>
          <dd>{{ project.defaultModel }}</dd>
        </template>
      </dl>
      <section class="thread-pane-memory" data-testid="thread-pane-memory" :aria-label="t('projects.memory.title')">
        <h3>{{ t('projects.memory.title') }}</h3>
        <p v-if="!project.memory?.length" class="thread-pane-note">{{ t('projects.memory.empty') }}</p>
        <ul v-else>
          <li v-for="item in project.memory" :key="item.id" :data-testid="`thread-pane-memory-${item.id}`">
            <span class="thread-pane-memory-text">{{ item.text }}</span>
            <span class="thread-pane-memory-by">{{ memoryBy(item.by) }}</span>
            <button type="button" class="thread-pane-memory-forget" :aria-label="`${t('projects.memory.forget')}: ${item.text}`" :title="t('projects.memory.forget')" @click="forget(item.id)">✕</button>
          </li>
        </ul>
        <form class="thread-pane-memory-add" @submit.prevent="remember">
          <NInput v-model:value="memoryDraft" size="small" :placeholder="t('projects.memory.placeholder')" :input-props="{ 'aria-label': t('projects.memory.placeholder') }" data-testid="thread-pane-memory-input" />
          <NButton size="small" attr-type="submit" :disabled="!memoryDraft.trim()" data-testid="thread-pane-memory-add">{{ t('projects.memory.add') }}</NButton>
        </form>
      </section>
    </div>
    </template>

    <template v-else>

    <div ref="listRef" class="thread-pane-messages" role="log" aria-live="polite">
      <p v-if="!hasChat" class="thread-pane-note">{{ t('projects.pane.starting') }}</p>
      <p v-else-if="!messages.length" class="thread-pane-note">{{ t('projects.pane.empty') }}</p>
      <div
        v-for="(item, index) in messages"
        :key="index"
        class="thread-pane-message"
        :class="item.role === 'user' ? 'thread-pane-message--user' : 'thread-pane-message--agent'"
      >
        <span class="thread-pane-role">{{ item.role === 'user' ? t('projects.pane.you') : live?.agent }}</span>
        <MarkdownRenderer :content="item.text" />
      </div>
    </div>

    <p v-if="error" class="thread-pane-error" role="alert">{{ error }}</p>
    <div v-if="blocked" class="thread-pane-blocked" role="status">
      <span>{{ t('projects.pane.blocked') }}</span>
      <NButton size="small" :disabled="!hasChat" @click="live && emit('open', live.sessionId)">{{ t('projects.pane.openChat') }}</NButton>
    </div>
    <footer v-else class="thread-pane-input">
      <NInput
        v-model:value="draft"
        type="textarea"
        :autosize="{ minRows: 1, maxRows: 6 }"
        :placeholder="t('projects.pane.placeholder')"
        :disabled="sending"
        data-testid="thread-pane-input"
        @keydown="onKeydown"
      />
      <NButton type="primary" :loading="sending" :disabled="!draft.trim()" data-testid="thread-pane-send" @click="send">
        {{ t('projects.pane.send') }}
      </NButton>
    </footer>
    </template>
    <p v-if="error && !threadId" class="thread-pane-error" role="alert">{{ error }}</p>
  </aside>
</template>

<style scoped lang="scss">
@use "@/styles/variables" as *;

.thread-pane {
  display: flex;
  flex: 0 0 clamp(320px, 42%, 640px);

  &--wide { flex-basis: clamp(520px, 72%, 1400px); }
  flex-direction: column;
  min-width: 0;
  border-inline-start: var(--border-width, 1px) solid $border-light;
  background-color: var(--theme-content-bg, $bg-main-surface);
}

.thread-pane-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 48px;
  padding: 6px 8px 6px 12px;
  border-bottom: var(--border-width, 1px) solid $border-light;
}

.thread-pane-title {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  line-height: 1.3;
}

.thread-pane-name {
  overflow: hidden;
  font-weight: 600;
  font-size: 13px;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.thread-pane-switcher {
  max-width: 100%;
}

.thread-pane-tabs {
  display: flex;
  gap: 4px;
  padding: 8px 12px 0;
}

.thread-pane-tab {
  border: 0;
  background: none;
  font: inherit;
  min-height: 32px;
  padding: 0 12px;
  border-radius: var(--radius-component, 6px);
  font-size: 13px;
  color: $text-secondary;

  &.active { background-color: $bg-secondary; color: $text-primary; }
  &:focus-visible { outline: 2px solid $accent-primary; outline-offset: -2px; }
}

.thread-pane-overview {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 10px;
  overflow-y: auto;
  padding: 8px 12px 12px;
}

.thread-pane-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.thread-pane-group-title {
  border: 0;
  background: none;
  font: inherit;
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  gap: 6px;
  min-height: 32px;
  font-size: 13px;
  color: $text-secondary;

  &:focus-visible { outline: 2px solid $accent-primary; outline-offset: 2px; }
}

.thread-pane-group-chevron {
  transform: rotate(0deg);
  transition: transform 0.15s ease;

  &.open { transform: rotate(90deg); }
}

.thread-pane-row {
  border: 0;
  background: none;
  font: inherit;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-height: 44px;
  padding: 8px;
  border-radius: var(--radius-component, 8px);
  text-align: start;

  &:hover { background-color: $bg-secondary; }
  &:focus-visible { outline: 2px solid $accent-primary; outline-offset: -2px; }
  &--resolved { opacity: 0.7; }
}

.thread-pane-row-icon {
  flex: none;
  margin-top: 3px;
}

.thread-pane-row-body {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}

.thread-pane-row-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.thread-pane-row-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: 14px;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: $text-primary;
}

.thread-pane-row-time {
  flex: none;
  font-size: 12px;
  color: $text-muted;
}

.thread-pane-row-last {
  overflow: hidden;
  font-size: 13px;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: $text-secondary;
}

.thread-pane-row-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 2px;
}

.thread-pane-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  overflow: hidden;
  padding: 0 6px;
  border: var(--border-width, 1px) solid $border-light;
  border-radius: 999px;
  font-size: 11px;
  line-height: 18px;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: $text-secondary;

  &--needs { border-color: $warning; color: $text-primary; }
}

.thread-pane-context {
  flex: 1;
  overflow-y: auto;
  padding: 12px;
  font-size: 13px;

  dl { margin: 0; }
  dt { margin-top: 12px; font-size: 11px; letter-spacing: 0.02em; text-transform: uppercase; color: $text-muted; }
  dt:first-child { margin-top: 0; }
  dd { margin: 2px 0 0; color: $text-primary; }
  code { font-size: 12px; word-break: break-all; }
}
.thread-pane-memory {
  margin-top: 16px;

  h3 { margin: 0 0 6px; font-size: 11px; font-weight: 500; letter-spacing: 0.02em; text-transform: uppercase; color: $text-muted; }
  ul { margin: 0 0 8px; padding: 0; list-style: none; }
  li { display: flex; align-items: flex-start; gap: 6px; padding: 6px 0; border-bottom: var(--border-width, 1px) solid $border-light; }
}
.thread-pane-memory-text { flex: 1; min-width: 0; overflow-wrap: anywhere; color: $text-primary; }
.thread-pane-memory-by { font-size: 11px; color: $text-muted; white-space: nowrap; }
.thread-pane-memory-forget {
  border: 0;
  background: none;
  font: inherit;
  min-width: 24px;
  min-height: 24px;
  color: $text-muted;
  cursor: pointer;

  &:hover { color: $text-primary; }
  &:focus-visible { outline: 2px solid $accent-primary; outline-offset: 1px; }
}
.thread-pane-memory-add { display: flex; gap: 6px; }
.thread-pane-artifact {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 36px;
  padding: 4px 8px;
  border-radius: var(--radius-component, 8px);
  color: $text-secondary;

  &:hover { background-color: $bg-secondary; }
}
.thread-pane-artifact-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: 13px;
  color: $text-primary;
  text-decoration: none;
  text-overflow: ellipsis;
  white-space: nowrap;

  &:hover { text-decoration: underline; }
  &:focus-visible { outline: 2px solid $accent-primary; outline-offset: 2px; }
}

.thread-pane-context-text {
  white-space: pre-wrap;
}

.thread-pane-meta {
  font-size: 11px;
  color: $text-muted;
}

.thread-pane-close {
  border: 0;
  background: none;
  font: inherit;
  flex: none;
  width: 44px;
  height: 44px;
  color: $text-muted;

  &:hover { color: $text-primary; }
  &:focus-visible { outline: 2px solid $accent-primary; outline-offset: -2px; }
}

.thread-pane-messages {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 12px;
  overflow-y: auto;
  padding: 12px;
}

.thread-pane-note {
  margin: 0;
  font-size: 13px;
  color: $text-secondary;
}

.thread-pane-message {
  max-width: 92%;
  padding: 8px 12px;
  border-radius: var(--radius-component, 8px);
  font-size: 13px;
  background-color: rgba(var(--text-primary-rgb), 0.04);

  &--user { align-self: flex-end; }
  &--agent { align-self: flex-start; }
}

.thread-pane-role {
  display: block;
  margin-bottom: 2px;
  font-size: 11px;
  color: $text-muted;
}

.thread-pane-error {
  margin: 0;
  padding: 6px 12px;
  font-size: 12px;
  color: $error;
}

.thread-pane-blocked {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-top: var(--border-width, 1px) solid $warning;
  font-size: 13px;

  span { flex: 1; }
}

.thread-pane-input {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  padding: 10px 12px;
  border-top: var(--border-width, 1px) solid $border-light;
}
</style>
