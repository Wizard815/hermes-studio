<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'
import { NButton, NCheckbox, NDropdown, NForm, NFormItem, NInput, NInputNumber, NModal, NPopconfirm, NSelect, useMessage, type DropdownOption } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import AgentStatusIcon from '@/components/common/AgentStatusIcon.vue'
import {
  createProject,
  listProjects,
  markThreadSeen,
  removeProject,
  removeThreadFromProject,
  updateProjectThread,
  setThreadResolved,
  startProjectThread,
  updateProject,
  getCoordination,
  saveCoordination,
  openOverallCoordinator,
  type CoordinationSettings,
  type CoordinatorMode,
  type Project,
  type ProjectThread,
} from '@/api/studio/projects'
import StudiosDialog from './StudiosDialog.vue'
import FolderPicker from './FolderPicker.vue'
import { useProjectFormChoices, LITE_LOGIC } from './project-form-choices'
import { THREAD_AGENTS, THREAD_GROUPS, groupThreads, needsSeen, projectSummary, threadDisplayStatus, threadMenuKeys, type ThreadMenuKey } from './project-groups'

/**
 * Projects in the chat list (the chat menu's Projects view): each project is a
 * coordinator chat plus threads whose agents run in herdr. Opening one opens
 * its chat in the normal chat view. With threadsInPane, a thread opens in the
 * pane beside its coordinator instead. See docs/projects.md.
 */
const props = defineProps<{
  /** The chat open in the chat view, to mark its row. */
  activeSessionId: string | null
  /** Threads open beside the coordinator (wide screens) instead of replacing it. */
  threadsInPane?: boolean
  /** The thread shown in that pane, to mark its row. */
  paneThreadId?: string | null
}>()

const emit = defineEmits<{
  open: [sessionId: string]
  thread: [project: Project, thread: ProjectThread]
  allThreads: [project: Project]
  back: []
}>()

const { t } = useI18n()
const message = useMessage()
const projects = ref<Project[]>([])
const loading = ref(true)
const loadError = ref('')
const expanded = ref<Set<string>>(new Set(readExpanded()))
const studiosOpen = ref(false)

function readExpanded(): string[] {
  try { return JSON.parse(localStorage.getItem('studio_projects_expanded') || '[]') } catch { return [] }
}

function toggle(id: string) {
  const next = new Set(expanded.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expanded.value = next
  try { localStorage.setItem('studio_projects_expanded', JSON.stringify([...next])) } catch { /* private mode */ }
}

async function refresh() {
  try {
    projects.value = await listProjects()
    loadError.value = ''
  } catch (error: any) {
    loadError.value = error?.message || String(error)
  } finally {
    loading.value = false
  }
}

let timer: ReturnType<typeof setInterval> | null = null
onMounted(() => {
  void refresh()
  void loadCoordination()
  // Thread states come from herdr; a few seconds behind is fine for a list.
  timer = setInterval(() => { if (document.visibilityState === 'visible') void refresh() }, 5000)
})
onUnmounted(() => { if (timer) clearInterval(timer) })

const sorted = computed(() => [...projects.value].sort((a, b) => b.updatedAt - a.updatedAt))
const agentOptions = computed(() => THREAD_AGENTS.map(value => ({ label: value, value })))

function openThread(project: Project, thread: ProjectThread) {
  if (props.threadsInPane) emit('thread', project, thread)
  else if (thread.sessionId) emit('open', thread.sessionId)
  // Opening a finished thread is reviewing it: it moves to Done.
  if (needsSeen(thread)) void markThreadSeen(project.id, thread.id).then(() => refresh()).catch(() => undefined)
}

function threadActive(thread: ProjectThread): boolean {
  if (props.threadsInPane && props.paneThreadId === thread.id) return true
  return !!thread.sessionId && props.activeSessionId === thread.sessionId
}

// --- New / edit project ---
const forgeOptions = computed(() => [
  { label: t('projects.forge.follow'), value: '' },
  { label: t('projects.forge.github'), value: 'github' },
  { label: t('projects.forge.home'), value: 'forge' },
])
const projectForm = reactive({ show: false, editing: '' as string, name: '', folder: '', instructions: '', brief: '', forge: '' as '' | 'github' | 'forge', defaultAgent: 'claude-code', defaultModel: '', repo: '', worktrees: true, wakeCoordinator: true, autoResolveDays: 3 as number | null, coordinatorMode: 'lite' as CoordinatorMode, liteModel: LITE_LOGIC, liteProvider: '', saving: false })
const { repoOptions, repoNotes, reposLoading, loadRepos, liteOptions, liteValue, pickLite, loadModels } = useProjectFormChoices(projectForm)
const browsing = ref(false)
function pickRepo(url: string | null) {
  projectForm.repo = url || ''
  // A picked repo names the project, unless the person already did.
  if (url && !projectForm.name.trim()) projectForm.name = url.replace(/\.git$/, '').split('/').pop() || ''
}
const modeOptions = computed(() => (['full', 'lite', 'simple', 'auto'] as const).map(value => ({ label: t(`liteCoordinators.mode.${value}`), value })))

// --- Lite coordinators: the overall chat and the switches (docs/lite-coordinators.md) ---
const coordination = ref<CoordinationSettings | null>(null)
const coordinationOpen = ref(false)
async function loadCoordination() {
  try { coordination.value = await getCoordination() } catch { coordination.value = null }
}
async function toggleCoordination(key: 'overall' | 'boards', value: boolean) {
  try {
    coordination.value = await saveCoordination({ [key]: value })
    window.dispatchEvent(new CustomEvent('studio-coordination-changed', { detail: coordination.value }))
  } catch (error: any) {
    message.error(t('projects.failed', { error: error?.message || String(error) }))
  }
}
async function openOverall() {
  try { emit('open', await openOverallCoordinator()) } catch (error: any) {
    message.error(t('projects.failed', { error: error?.message || String(error) }))
  }
}

function openNewProject() {
  Object.assign(projectForm, { show: true, editing: '', name: '', folder: '', instructions: '', brief: '', forge: '', defaultAgent: 'claude-code', defaultModel: '', repo: '', worktrees: true, wakeCoordinator: true, autoResolveDays: 3, coordinatorMode: 'lite', liteModel: LITE_LOGIC, liteProvider: '', saving: false })
  browsing.value = false
  void loadRepos()
  void loadModels()
}

function openEditProject(project: Project) {
  Object.assign(projectForm, {
    show: true, editing: project.id, name: project.name, folder: project.folder,
    instructions: project.instructions, brief: project.brief?.text || '', forge: project.forge || '', defaultAgent: project.defaultAgent, defaultModel: project.defaultModel || '',
    worktrees: project.worktrees !== false, wakeCoordinator: project.wakeCoordinator !== false, autoResolveDays: project.autoResolveDays ?? 3, coordinatorMode: project.coordinatorMode || 'full', liteModel: project.liteModel || '', liteProvider: project.liteProvider || '', saving: false,
  })
  browsing.value = false
  void loadModels()
}

async function saveProject() {
  if (!projectForm.name.trim()) return
  projectForm.saving = true
  try {
    const input = { name: projectForm.name, folder: projectForm.folder, instructions: projectForm.instructions, ...(projectForm.brief.trim() ? { brief: projectForm.brief.trim() } : {}), ...(projectForm.editing || projectForm.forge ? { forge: projectForm.forge } : {}), defaultAgent: projectForm.defaultAgent, defaultModel: projectForm.defaultModel.trim(), ...(!projectForm.editing && projectForm.repo.trim() ? { repo: projectForm.repo.trim() } : {}), worktrees: projectForm.worktrees, wakeCoordinator: projectForm.wakeCoordinator, autoResolveDays: projectForm.autoResolveDays ?? 3, coordinatorMode: projectForm.coordinatorMode, liteModel: projectForm.liteModel.trim(), liteProvider: projectForm.liteProvider }
    const saved = projectForm.editing ? await updateProject(projectForm.editing, input) : await createProject(input)
    projectForm.show = false
    await refresh()
    if (!projectForm.editing) {
      if (!expanded.value.has(saved.id)) toggle(saved.id)
      emit('open', saved.coordinatorSessionId)
    }
  } catch (error: any) {
    message.error(t('projects.failed', { error: error?.message || String(error) }))
  } finally {
    projectForm.saving = false
  }
}

async function stopProject(project: Project) {
  try {
    await removeProject(project.id)
    await refresh()
  } catch (error: any) {
    message.error(t('projects.failed', { error: error?.message || String(error) }))
  }
}

// --- New thread ---
const threadForm = reactive({ show: false, projectId: '', title: '', brief: '', agent: 'claude-code', model: '', saving: false })

function openNewThread(project: Project) {
  Object.assign(threadForm, { show: true, projectId: project.id, title: '', brief: '', agent: project.defaultAgent, model: project.defaultModel || '', saving: false })
}

async function saveThread() {
  if (!threadForm.brief.trim()) return
  threadForm.saving = true
  try {
    await startProjectThread(threadForm.projectId, { title: threadForm.title, brief: threadForm.brief, agent: threadForm.agent, model: threadForm.model.trim() || undefined })
    threadForm.show = false
    message.success(t('projects.threadStarted'))
    await refresh()
  } catch (error: any) {
    message.error(t('projects.failed', { error: error?.message || String(error) }))
  } finally {
    threadForm.saving = false
  }
}

async function toggleResolved(project: Project, thread: ProjectThread) {
  try {
    await setThreadResolved(project.id, thread.id, !thread.resolved)
    await refresh()
  } catch (error: any) {
    message.error(t('projects.failed', { error: error?.message || String(error) }))
  }
}

// --- A thread's right-click menu (also the keyboard's menu key) ---
const menu = reactive({ show: false, x: 0, y: 0, project: null as Project | null, thread: null as ProjectThread | null })
const MENU_LABELS: Record<ThreadMenuKey, string> = {
  open: 'projectStages.menu.open', openChat: 'projectStages.menu.openChat', markRead: 'projectStages.menu.markRead',
  rename: 'projectStages.menu.rename', pin: 'projectStages.menu.pin', unpin: 'projectStages.menu.unpin',
  resolve: 'projects.resolve', reopen: 'projects.reopen', remove: 'projectStages.menu.remove',
}
const menuOptions = computed<DropdownOption[]>(() => {
  if (!menu.thread) return []
  return threadMenuKeys(menu.thread, !!props.threadsInPane).flatMap((group, index) => [
    ...(index ? [{ type: 'divider', key: `d${index}` }] : []),
    ...group.map(key => ({ key, label: t(MENU_LABELS[key]), props: key === 'remove' ? { class: 'project-menu-danger' } : undefined })),
  ])
})

function openMenu(event: MouseEvent, project: Project, thread: ProjectThread) {
  event.preventDefault()
  const target = event.currentTarget as HTMLElement | null
  // The menu key gives no pointer position: open it under the row.
  const box = target?.getBoundingClientRect()
  Object.assign(menu, { show: true, project, thread, x: event.clientX || (box ? box.left + 24 : 0), y: event.clientY || (box ? box.bottom : 0) })
}

const renameForm = reactive({ show: false, title: '', saving: false })
const removeConfirm = ref(false)

async function onMenu(key: ThreadMenuKey) {
  menu.show = false
  const { project, thread } = menu
  if (!project || !thread) return
  try {
    if (key === 'open') openThread(project, thread)
    else if (key === 'openChat') { if (thread.sessionId) emit('open', thread.sessionId) }
    else if (key === 'markRead') { await markThreadSeen(project.id, thread.id); await refresh() }
    else if (key === 'rename') Object.assign(renameForm, { show: true, title: thread.title, saving: false })
    else if (key === 'pin' || key === 'unpin') { await updateProjectThread(project.id, thread.id, { pinned: key === 'pin' }); await refresh() }
    else if (key === 'resolve' || key === 'reopen') await toggleResolved(project, thread)
    else if (key === 'remove') removeConfirm.value = true
  } catch (error: any) {
    message.error(t('projects.failed', { error: error?.message || String(error) }))
  }
}

async function saveRename() {
  const { project, thread } = menu
  if (!project || !thread || !renameForm.title.trim()) return
  renameForm.saving = true
  try {
    await updateProjectThread(project.id, thread.id, { title: renameForm.title.trim() })
    renameForm.show = false
    await refresh()
  } catch (error: any) {
    message.error(t('projects.failed', { error: error?.message || String(error) }))
  } finally {
    renameForm.saving = false
  }
}

async function removeThread() {
  const { project, thread } = menu
  removeConfirm.value = false
  if (!project || !thread) return
  try {
    await removeThreadFromProject(project.id, thread.id)
    await refresh()
  } catch (error: any) {
    message.error(t('projects.failed', { error: error?.message || String(error) }))
  }
}

defineExpose({ refresh })
</script>

<template>
  <div class="projects-list" data-testid="projects-list">
    <div class="projects-head">
      <button type="button" class="projects-back" data-testid="projects-back" @click="emit('back')">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="15 18 9 12 15 6" /></svg>
        <span>{{ t('projects.back') }}</span>
      </button>
      <div class="projects-head-actions">
        <button type="button" class="projects-new" data-testid="projects-studios" :aria-label="t('studios.title')" :title="t('studios.title')" @click="studiosOpen = true">
          <!-- Two linked screens: other Studios. -->
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="2" y="4" width="9" height="7" rx="1" /><rect x="13" y="13" width="9" height="7" rx="1" /><path d="M6.5 11v3h6.5" /></svg>
          <span>{{ t('studioTerminal.studios') }}</span>
        </button>
        <button type="button" class="projects-new" data-testid="projects-coordination" :aria-label="t('liteCoordinators.switches')" :title="t('liteCoordinators.switches')" @click="coordinationOpen = true">
          <!-- Two switches: the coordination extras. -->
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="2" y="5" width="20" height="6" rx="3" /><circle cx="17" cy="8" r="1.5" /><rect x="2" y="13" width="20" height="6" rx="3" /><circle cx="7" cy="16" r="1.5" /></svg>
        </button>
        <button type="button" class="projects-new" data-testid="projects-new" @click="openNewProject">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
          <span>{{ t('projects.newProject') }}</span>
        </button>
      </div>
    </div>

    <div v-if="loadError" class="projects-note" role="alert">
      <span>{{ t('projects.failed', { error: loadError }) }}</span>
      <button type="button" class="projects-link" @click="refresh">{{ t('common.retry') }}</button>
    </div>
    <p v-else-if="!loading && !projects.length" class="projects-note" data-testid="projects-empty">{{ t('projects.empty') }}</p>

    <button
      v-if="coordination?.overall && projects.length"
      type="button"
      class="project-item project-item--coordinator projects-overall"
      :class="{ active: !!coordination?.overallSessionId && props.activeSessionId === coordination?.overallSessionId }"
      :aria-current="coordination?.overallSessionId && props.activeSessionId === coordination?.overallSessionId ? 'page' : undefined"
      data-testid="projects-overall"
      @click="openOverall"
    >
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="3" /><path d="M12 2v4M12 18v4M2 12h4M18 12h4" /></svg>
      <span class="project-item-title">{{ t('liteCoordinators.overall') }}</span>
      <span class="project-badge">{{ t('liteCoordinators.mode.lite') }}</span>
    </button>

    <section v-for="project in sorted" :key="project.id" class="project" :data-testid="`project-${project.id}`">
      <div class="project-row">
        <button
          type="button"
          class="project-toggle"
          :aria-expanded="expanded.has(project.id)"
          @click="toggle(project.id)"
        >
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="project-chevron" :class="{ open: expanded.has(project.id) }" aria-hidden="true"><polyline points="9 18 15 12 9 6" /></svg>
          <span class="project-name">{{ project.name }}</span>
        </button>
        <div v-if="projectSummary(project).length" class="project-badges">
          <span v-for="item in projectSummary(project)" :key="item.key" class="project-badge" :class="`project-badge--${item.key}`">
            {{ item.key === 'review' ? t('projectStages.badgeReview', { n: item.count }) : t(`projects.badge.${item.key}`, { n: item.count }) }}
          </span>
        </div>
      </div>

      <div v-if="expanded.has(project.id)" class="project-body">
        <button
          type="button"
          class="project-item project-item--coordinator"
          :class="{ active: props.activeSessionId === project.coordinatorSessionId }"
          :aria-current="props.activeSessionId === project.coordinatorSessionId ? 'page' : undefined"
          data-testid="project-coordinator"
          @click="emit('open', project.coordinatorSessionId)"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg>
          <span class="project-item-title">{{ t('projects.coordinator') }}</span>
          <span v-if="project.coordinatorMode && project.coordinatorMode !== 'full'" class="project-badge" :data-testid="`project-mode-${project.id}`">{{ t(`liteCoordinators.mode.${project.coordinatorMode}`) }}</span>
        </button>
        <div class="project-actions">
          <button type="button" class="projects-link" data-testid="project-new-thread" @click="openNewThread(project)">+ {{ t('projects.newThread') }}</button>
          <button v-if="props.threadsInPane && project.threads.length" type="button" class="projects-link" data-testid="project-all-threads" @click="emit('allThreads', project)">{{ t('projects.allThreadsLink') }}</button>
          <button type="button" class="projects-link" @click="openEditProject(project)">{{ t('projects.edit') }}</button>
          <NPopconfirm @positive-click="stopProject(project)">
            <template #trigger>
              <button type="button" class="projects-link">{{ t('projects.remove') }}</button>
            </template>
            {{ t('projects.removeConfirm', { name: project.name }) }}
          </NPopconfirm>
        </div>

        <template v-for="group in THREAD_GROUPS" :key="group">
          <template v-if="groupThreads(project.threads)[group].length">
            <div class="project-group">{{ t(`projectStages.groups.${group}`) }}</div>
            <div
              v-for="thread in groupThreads(project.threads)[group]"
              :key="thread.id"
              class="project-item project-thread"
              :class="{ active: threadActive(thread) }"
              :data-testid="`project-thread-${thread.id}`"
              @contextmenu="openMenu($event, project, thread)"
            >
              <button
                type="button"
                class="project-thread-open"
                :disabled="!thread.sessionId && !props.threadsInPane"
                :title="thread.sessionId || props.threadsInPane ? thread.title : t('projects.threadNoChat')"
                :aria-current="threadActive(thread) ? 'page' : undefined"
                @click="openThread(project, thread)"
              >
                <AgentStatusIcon :status="threadDisplayStatus(thread.liveStatus)" :live="thread.liveStatus !== 'idle' && thread.liveStatus !== 'gone'" />
                <span class="project-thread-text">
                  <span class="project-item-title"><span v-if="thread.pinned" class="project-thread-pin" :title="t('projectStages.menu.pinned')" :aria-label="t('projectStages.menu.pinned')">📌 </span>{{ thread.title }}</span>
                  <span class="project-item-meta">
                    <span v-if="thread.stage === 'needs_you' && thread.liveStatus !== 'blocked'" class="project-thread-failed" :title="t('projectStages.failedHint')">{{ t('projectStages.failed') }} · </span>{{ thread.liveStatus === 'starting' ? t('projects.starting') : thread.model ? `${thread.agent} · ${thread.model}` : thread.agent }}
                  </span>
                </span>
              </button>
              <button
                type="button"
                class="project-thread-resolve"
                :aria-label="thread.resolved ? t('projects.reopen') : t('projects.resolve')"
                :title="thread.resolved ? t('projects.reopen') : t('projects.resolve')"
                @click="toggleResolved(project, thread)"
              >{{ thread.resolved ? '↺' : '✓' }}</button>
            </div>
          </template>
        </template>
      </div>
    </section>

    <StudiosDialog v-model:show="studiosOpen" :projects="projects" />

    <NDropdown
      placement="bottom-start"
      trigger="manual"
      :x="menu.x"
      :y="menu.y"
      :options="menuOptions"
      :show="menu.show"
      data-testid="project-thread-menu"
      @select="onMenu"
      @clickoutside="menu.show = false"
    />

    <NModal v-model:show="renameForm.show" preset="card" :title="t('projectStages.menu.rename')" style="max-width: 420px">
      <NInput v-model:value="renameForm.title" :maxlength="120" data-testid="thread-rename-input" @keydown.enter.prevent="saveRename" />
      <template #footer>
        <div class="projects-modal-actions">
          <NButton @click="renameForm.show = false">{{ t('projects.cancel') }}</NButton>
          <NButton type="primary" :loading="renameForm.saving" :disabled="!renameForm.title.trim()" data-testid="thread-rename-save" @click="saveRename">{{ t('projectStages.menu.save') }}</NButton>
        </div>
      </template>
    </NModal>

    <NModal v-model:show="removeConfirm" preset="card" :title="t('projectStages.menu.remove')" style="max-width: 420px">
      <p>{{ t('projectStages.menu.removeConfirm', { title: menu.thread?.title || '' }) }}</p>
      <template #footer>
        <div class="projects-modal-actions">
          <NButton @click="removeConfirm = false">{{ t('projects.cancel') }}</NButton>
          <NButton type="error" data-testid="thread-remove-confirm" @click="removeThread">{{ t('projectStages.menu.remove') }}</NButton>
        </div>
      </template>
    </NModal>

    <NModal v-model:show="projectForm.show" preset="card" :title="projectForm.editing ? t('projects.edit') : t('projects.newProject')" style="max-width: 520px">
      <NForm label-placement="top" @submit.prevent="saveProject">
        <NFormItem :label="t('projects.form.name')" required>
          <NInput v-model:value="projectForm.name" :maxlength="80" data-testid="project-form-name" />
        </NFormItem>
        <NFormItem :label="t('projects.form.folder')" :feedback="t('projects.form.folderHint')">
          <div class="project-form-stack">
            <div class="project-form-row">
              <NInput v-model:value="projectForm.folder" placeholder="~/code/my-app" data-testid="project-form-folder" />
              <NButton :aria-expanded="browsing" data-testid="project-form-browse" @click="browsing = !browsing">{{ browsing ? t('projectPicker.hideBrowse') : t('projectPicker.browse') }}</NButton>
            </div>
            <FolderPicker v-if="browsing" :model-value="projectForm.folder" :remember-selection="false" data-theme-surface="card" @update:model-value="value => projectForm.folder = value || ''" />
          </div>
        </NFormItem>
        <NFormItem v-if="!projectForm.editing" :label="t('projects.form.repo')" :feedback="t('projects.form.repoHint')">
          <div class="project-form-stack">
            <NSelect
              :value="projectForm.repo || null"
              :options="repoOptions"
              :loading="reposLoading"
              :placeholder="t('projectPicker.pickRepo')"
              :aria-label="t('projectPicker.pickRepo')"
              filterable
              clearable
              data-testid="project-form-repo-pick"
              @update:value="pickRepo"
            />
            <p v-for="note in repoNotes" :key="note" class="project-form-note" role="status">{{ note }}</p>
            <NInput v-model:value="projectForm.repo" :placeholder="t('projectPicker.repoLink')" :input-props="{ 'aria-label': t('projectPicker.repoLink') }" data-testid="project-form-repo" />
          </div>
        </NFormItem>
        <NFormItem :label="t('projects.form.instructions')" :feedback="t('projects.form.instructionsHint')">
          <NInput v-model:value="projectForm.instructions" type="textarea" :autosize="{ minRows: 3, maxRows: 10 }" :maxlength="8000" />
        </NFormItem>
        <NFormItem v-if="projectForm.editing" :label="t('projects.form.livingBrief')" :feedback="t('projects.form.livingBriefHint')">
          <NInput v-model:value="projectForm.brief" type="textarea" :autosize="{ minRows: 2, maxRows: 8 }" :maxlength="1500" data-testid="project-form-brief" />
        </NFormItem>
        <NFormItem :label="t('projects.forge.label')" :feedback="t('projects.forge.hint')">
          <NSelect v-model:value="projectForm.forge" :options="forgeOptions" data-testid="project-form-forge" />
        </NFormItem>
        <NFormItem :label="t('projects.form.defaultAgent')">
          <NSelect v-model:value="projectForm.defaultAgent" :options="agentOptions" filterable tag />
        </NFormItem>
        <NFormItem :label="t('projects.form.defaultModel')" :feedback="t('projects.form.defaultModelHint')">
          <NInput v-model:value="projectForm.defaultModel" data-testid="project-form-model" />
        </NFormItem>
        <NFormItem :show-label="false" :feedback="t('projects.form.worktreesHint')">
          <NCheckbox v-model:checked="projectForm.worktrees" data-testid="project-form-worktrees">{{ t('projects.form.worktrees') }}</NCheckbox>
        </NFormItem>
        <NFormItem :label="t('liteCoordinators.modeLabel')" :feedback="t('liteCoordinators.modeHint')">
          <NSelect v-model:value="projectForm.coordinatorMode" :options="modeOptions" data-testid="project-form-mode" />
        </NFormItem>
        <NFormItem v-if="projectForm.coordinatorMode === 'lite' || projectForm.coordinatorMode === 'auto'" :label="t('liteCoordinators.liteModel')" :feedback="t('liteCoordinators.liteModelHint')">
          <NSelect :value="liteValue" :options="liteOptions" filterable data-testid="project-form-lite-model" @update:value="pickLite" />
        </NFormItem>
        <NFormItem :show-label="false">
          <NCheckbox v-model:checked="projectForm.wakeCoordinator" data-testid="project-form-wake">{{ t('projects.form.wakeCoordinator') }}</NCheckbox>
        </NFormItem>
        <NFormItem :label="t('projectStages.autoResolve')" :feedback="t('projectStages.autoResolveHint')">
          <NInputNumber v-model:value="projectForm.autoResolveDays" :min="0" :max="90" :precision="0" data-testid="project-form-auto-resolve" style="width: 120px" />
        </NFormItem>
      </NForm>
      <template #footer>
        <div class="projects-modal-actions">
          <NButton @click="projectForm.show = false">{{ t('projects.cancel') }}</NButton>
          <NButton type="primary" :loading="projectForm.saving" :disabled="!projectForm.name.trim()" data-testid="project-form-save" @click="saveProject">
            {{ projectForm.editing ? t('projects.save') : t('projects.create') }}
          </NButton>
        </div>
      </template>
    </NModal>

    <NModal v-model:show="coordinationOpen" preset="card" :title="t('liteCoordinators.switches')" style="max-width: 480px" data-testid="coordination-dialog">
      <p class="projects-note">{{ t('liteCoordinators.switchesHint') }}</p>
      <NForm label-placement="top">
        <NFormItem :show-label="false" :feedback="t('liteCoordinators.overallHint')">
          <NCheckbox :checked="coordination?.overall !== false" :disabled="!coordination" data-testid="coordination-overall" @update:checked="value => toggleCoordination('overall', value)">{{ t('liteCoordinators.overallSwitch') }}</NCheckbox>
        </NFormItem>
        <NFormItem :show-label="false" :feedback="t('liteCoordinators.boardsHint')">
          <NCheckbox :checked="coordination?.boards !== false" :disabled="!coordination" data-testid="coordination-boards" @update:checked="value => toggleCoordination('boards', value)">{{ t('liteCoordinators.boardsSwitch') }}</NCheckbox>
        </NFormItem>
      </NForm>
    </NModal>

    <NModal v-model:show="threadForm.show" preset="card" :title="t('projects.newThread')" style="max-width: 560px">
      <NForm label-placement="top" @submit.prevent="saveThread">
        <NFormItem :label="t('projects.form.threadTitle')">
          <NInput v-model:value="threadForm.title" :maxlength="120" />
        </NFormItem>
        <NFormItem :label="t('projects.form.brief')" :feedback="t('projects.form.briefHint')" required>
          <NInput v-model:value="threadForm.brief" type="textarea" :autosize="{ minRows: 4, maxRows: 14 }" data-testid="thread-form-brief" />
        </NFormItem>
        <NFormItem :label="t('projects.form.agent')">
          <NSelect v-model:value="threadForm.agent" :options="agentOptions" filterable tag />
        </NFormItem>
        <NFormItem :label="t('projects.form.model')" :feedback="t('projects.form.modelHint')">
          <NInput v-model:value="threadForm.model" data-testid="thread-form-model" />
        </NFormItem>
      </NForm>
      <template #footer>
        <div class="projects-modal-actions">
          <NButton @click="threadForm.show = false">{{ t('projects.cancel') }}</NButton>
          <NButton type="primary" :loading="threadForm.saving" :disabled="!threadForm.brief.trim()" data-testid="thread-form-start" @click="saveThread">
            {{ t('projects.start') }}
          </NButton>
        </div>
      </template>
    </NModal>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.project-form-stack { display: flex; flex-direction: column; gap: calc(6px * var(--spacing-scale, 1)); width: 100%; min-width: 0; }
.project-form-row { display: flex; gap: calc(6px * var(--spacing-scale, 1)); }
.project-form-note { margin: 0; font-size: 12px; color: $text-secondary; }

.projects-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 4px 0;
  color: $text-primary;
}

.projects-head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 2px 4px;
  padding: 2px 8px 6px;
}

.projects-head-actions { display: flex; align-items: center; gap: 2px; }

.projects-back,
.projects-new,
.projects-link,
.project-toggle,
.project-item,
.project-thread-open,
.project-thread-resolve {
  font: inherit;
  color: inherit;
  background: none;
  border: 0;
  cursor: pointer;
}

.projects-back,
.projects-new {
  display: inline-flex;
  white-space: nowrap;
  align-items: center;
  gap: 4px;
  min-height: 32px;
  padding: 4px 6px;
  border-radius: var(--radius-component, 6px);
  font-size: 12px;
  color: $text-secondary;

  &:hover { color: $text-primary; }
}

.projects-link {
  padding: 2px 4px;
  font-size: 12px;
  color: $text-secondary;
  text-decoration: underline;
  text-underline-offset: 2px;

  &:hover { color: $text-primary; }
}

.projects-note {
  margin: 4px 12px;
  font-size: 12px;
  line-height: 1.5;
  color: $text-secondary;
}

.project-row {
  display: flex;
  flex-direction: column;
  padding: 0 8px;
}

// Counts sit under the name so a long name and three counts both fit.
.project-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 0 0 4px 16px;
}

.project-toggle {
  display: flex;
  flex: 1;
  min-width: 0;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  text-align: start;
}

.project-chevron {
  flex: none;
  transition: transform 0.15s ease;

  &.open { transform: rotate(90deg); }
}

.project-name {
  overflow: hidden;
  font-weight: 600;
  font-size: 13px;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.project-badge {
  flex: none;
  padding: 0 6px;
  border: var(--border-width, 1px) solid $border-light;
  border-radius: 999px;
  font-size: 11px;
  line-height: 18px;
  color: $text-secondary;

  &--needsYou {
    border-color: $warning;
    color: $text-primary;
  }

  &--review {
    border-color: $accent-primary;
    color: $text-primary;
  }
}

:global(.project-menu-danger) {
  color: $error;
}

.project-thread-pin {
  font-size: 10px;
}

.project-thread-failed {
  color: $error;
  font-weight: 600;
}

.project-body {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 0 0 6px 10px;
}

.project-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 0 8px 2px 4px;
}

.project-group {
  padding: 6px 8px 2px;
  font-size: 11px;
  letter-spacing: 0.02em;
  text-transform: uppercase;
  color: $text-muted;
}

.project-item {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  padding: 0 8px;
  border-radius: var(--radius-component, 6px);
  text-align: start;

  &.active { box-shadow: inset 2px 0 0 $accent-primary; }
}

.project-thread {
  padding: 0;
}

.project-thread-open {
  display: flex;
  flex: 1;
  min-width: 0;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  padding: 0 8px;
  text-align: start;

  &:disabled { cursor: default; color: $text-secondary; }
}

.project-thread-text {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  padding: 3px 0;
  line-height: 1.3;
}

.project-item-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: 13px;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.project-item-meta {
  flex: none;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 11px;
  color: $text-muted;
}

.project-thread-resolve {
  flex: none;
  width: 32px;
  height: 32px;
  font-size: 12px;
  color: $text-muted;

  &:hover { color: $text-primary; }
}

.projects-back:focus-visible,
.projects-new:focus-visible,
.projects-link:focus-visible,
.project-toggle:focus-visible,
.project-item:focus-visible,
.project-thread-open:focus-visible,
.project-thread-resolve:focus-visible {
  outline: 2px solid $accent-primary;
  outline-offset: -2px;
}

.projects-modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
