import { request } from '../client'

/** herdr's agent states, plus `starting` (just launched) and `gone` (its pane closed). */
export type ProjectThreadStatus = 'starting' | 'working' | 'blocked' | 'done' | 'idle' | 'unknown' | 'gone'

/** Where a thread is for the person (docs/projects.md#thread-stages); the same names as FAITH's projects. */
export type ThreadStage = 'working' | 'needs_you' | 'review' | 'done' | 'resolved'

export interface ProjectThread {
  id: string
  title: string
  agent: string
  /** Its model, '' for the agent's own default. */
  model?: string
  provider?: string
  brief: string
  paneId: string
  /** '' until herdr reports the agent's session (agents herdr detects). */
  sessionId: string
  /** Its own git worktree, or the project folder when it has none. */
  workspace: string
  /** Its branch when it has its own worktree, else ''. */
  branch: string
  status: ProjectThreadStatus
  liveStatus: ProjectThreadStatus
  /** From the server; older servers leave it out. */
  stage?: ThreadStage
  resolved: boolean
  /** Its agent stopped mid-task (herdr pane closed). */
  failed?: boolean
  finishedAt?: number
  seenAt?: number
  /** Pinned threads show first in their group. */
  pinned?: boolean
  /** Every pull request its chat opened; older servers leave it out. */
  prs?: string[]
  /** Its pull request link, '' when none. */
  pr: string
  createdAt: number
  updatedAt: number
}

export type ProjectTaskColumn = 'todo' | 'doing' | 'review' | 'done'

/** A board card that is not a thread (yet). */
export interface ProjectTask {
  id: string
  title: string
  notes: string
  column: ProjectTaskColumn
  pr: string
  threadId: string
  createdAt: number
  updatedAt: number
}

export interface ProjectArtifact { id: string; title: string; ref: string; kind: 'file' | 'link'; threadId: string; createdAt: number }

export interface ProjectMemory { id: string; text: string; by: string; createdAt: number }

export interface Project {
  id: string
  name: string
  folder: string
  /** The git URL the folder was cloned from, '' when none. */
  repo?: string
  instructions: string
  /** The living brief: where the project is now, rewritten as it moves on. */
  brief?: { text: string; by: string; at: number; history: Array<{ text: string; by: string; at: number }> }
  forge?: '' | 'github' | 'forge'
  profile: string
  categoryId: number | null
  coordinatorSessionId: string
  defaultAgent: string
  /** Model for the default agent's threads, '' for its own default. */
  defaultModel?: string
  worktrees: boolean
  wakeCoordinator: boolean
  /** full: a model coordinates; lite: word logic, no model; auto: Lite while Argos is busy (docs/lite-coordinators.md). */
  coordinatorMode?: CoordinatorMode
  /** Lite's chat model, 'ranker' for the decision logic, '' for Studio's default. */
  liteModel?: string
  /** The connected provider a picked Lite model belongs to. */
  liteProvider?: string
  threads: ProjectThread[]
  tasks: ProjectTask[]
  memory?: ProjectMemory[]
  artifacts?: ProjectArtifact[]
  /** Done threads resolve after this many days; 0 never. */
  autoResolveDays?: number
  counts: { needsYou: number; working: number; review?: number; done: number; resolved: number }
  createdAt: number
  updatedAt: number
}

export interface ProjectInput {
  name?: string
  folder?: string
  instructions?: string
  brief?: string
  forge?: '' | 'github' | 'forge'
  defaultAgent?: string
  defaultModel?: string
  repo?: string
  profile?: string
  worktrees?: boolean
  wakeCoordinator?: boolean
  autoResolveDays?: number
  coordinatorMode?: CoordinatorMode
  liteModel?: string
  liteProvider?: string
}

export type CoordinatorMode = 'full' | 'lite' | 'simple' | 'auto'

/** Switches for the extras beyond project coordinators: the overall Lite coordinator and chat Boards. */
export interface CoordinationSettings { overall: boolean; boards: boolean; overallSessionId: string }

export const getCoordination = async () => (await request<{ settings: CoordinationSettings }>('/api/studio/coordination')).settings

export const saveCoordination = async (change: Partial<Pick<CoordinationSettings, 'overall' | 'boards'>>) =>
  (await request<{ settings: CoordinationSettings }>('/api/studio/coordination', { method: 'PUT', body: JSON.stringify(change) })).settings

/** The overall Lite coordinator's chat (made on first use). */
export const openOverallCoordinator = async () => (await request<{ sessionId: string }>('/api/studio/projects/overall', { method: 'POST', body: '{}' })).sessionId

const base = '/api/studio/projects'
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) })

export const listProjects = async () => (await request<{ projects: Project[] }>(base)).projects

export const createProject = async (input: ProjectInput) =>
  (await request<{ project: Project }>(base, json('POST', input))).project

export const updateProject = async (id: string, input: ProjectInput) =>
  (await request<{ project: Project }>(`${base}/${encodeURIComponent(id)}`, json('PUT', input))).project

export const removeProject = (id: string) =>
  request<{ removed: boolean }>(`${base}/${encodeURIComponent(id)}`, { method: 'DELETE' })

export const startProjectThread = async (id: string, input: { title?: string; brief: string; agent?: string; model?: string }) =>
  (await request<{ thread: ProjectThread }>(`${base}/${encodeURIComponent(id)}/threads`, json('POST', input))).thread

export const addChatToProject = async (id: string, sessionId: string) =>
  (await request<{ thread: ProjectThread }>(`${base}/${encodeURIComponent(id)}/chats`, json('POST', { sessionId }))).thread

export const setThreadResolved = async (id: string, threadId: string, resolved: boolean) =>
  (await request<{ thread: ProjectThread }>(`${base}/${encodeURIComponent(id)}/threads/${encodeURIComponent(threadId)}/resolved`, json('PUT', { resolved }))).thread

/** The person opened a thread: a finished one moves from review to done. */
export const markThreadSeen = async (id: string, threadId: string) =>
  (await request<{ thread: ProjectThread }>(`${base}/${encodeURIComponent(id)}/threads/${encodeURIComponent(threadId)}/seen`, json('POST', {}))).thread

/** Rename or pin a thread (its menu); a new title renames its chat too. */
export const updateProjectThread = async (id: string, threadId: string, change: { title?: string; pinned?: boolean }) =>
  (await request<{ thread: ProjectThread }>(`${base}/${encodeURIComponent(id)}/threads/${encodeURIComponent(threadId)}`, json('PUT', change))).thread

export const removeThreadFromProject = (id: string, threadId: string) =>
  request<{ ok: true }>(`${base}/${encodeURIComponent(id)}/threads/${encodeURIComponent(threadId)}`, { method: 'DELETE' })

export interface ThreadMessage { role: string; text: string }

export const readProjectThread = (id: string, threadId: string, limit = 20) =>
  request<{ thread: ProjectThread; messages: ThreadMessage[] }>(`${base}/${encodeURIComponent(id)}/threads/${encodeURIComponent(threadId)}?limit=${limit}`)

export const messageProjectThread = (id: string, threadId: string, text: string) =>
  request<unknown>(`${base}/${encodeURIComponent(id)}/threads/${encodeURIComponent(threadId)}/message`, json('POST', { text }))

export const getProject = async (id: string) =>
  (await request<{ project: Project }>(`${base}/${encodeURIComponent(id)}`)).project

export const addProjectTask = async (id: string, input: { title: string; notes?: string; column?: ProjectTaskColumn; pr?: string }) =>
  (await request<{ task: ProjectTask }>(`${base}/${encodeURIComponent(id)}/tasks`, json('POST', input))).task

export const updateProjectTask = async (id: string, taskId: string, change: Partial<Pick<ProjectTask, 'title' | 'notes' | 'column' | 'pr'>>) =>
  (await request<{ task: ProjectTask }>(`${base}/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}`, json('PUT', change))).task

export const removeProjectTask = (id: string, taskId: string) =>
  request<{ removed: true }>(`${base}/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}`, { method: 'DELETE' })

export const startProjectTask = (id: string, taskId: string, agent?: string) =>
  request<{ task: ProjectTask; thread: ProjectThread }>(`${base}/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/start`, json('POST', { agent }))

export const setProjectThreadPr = async (id: string, threadId: string, pr: string) =>
  (await request<{ thread: ProjectThread }>(`${base}/${encodeURIComponent(id)}/threads/${encodeURIComponent(threadId)}/pr`, json('PUT', { pr }))).thread

export const rememberInProject = async (id: string, text: string) =>
  (await request<{ memory: ProjectMemory }>(`${base}/${encodeURIComponent(id)}/memory`, json('POST', { text }))).memory

export const forgetInProject = (id: string, memoryId: string) =>
  request<{ removed: true }>(`${base}/${encodeURIComponent(id)}/memory/${encodeURIComponent(memoryId)}`, { method: 'DELETE' })

export const addProjectArtifact = async (id: string, input: { title?: string; path?: string; url?: string; thread?: string }) =>
  (await request<{ artifact: ProjectArtifact }>(`${base}/${encodeURIComponent(id)}/artifacts`, json('POST', input))).artifact

export const removeProjectArtifact = (id: string, artifactId: string) =>
  request<{ removed: true }>(`${base}/${encodeURIComponent(id)}/artifacts/${encodeURIComponent(artifactId)}`, { method: 'DELETE' })

export interface PrStatus { state: 'open' | 'draft' | 'merged' | 'closed'; checks: 'passing' | 'failing' | 'pending' | 'none'; mergeable: string; title: string; updatedAt: string }
export type PrResult = PrStatus | { error: string }

export const getProjectPrStatuses = async (id: string) =>
  (await request<{ statuses: Record<string, PrResult> }>(`${base}/${encodeURIComponent(id)}/prs`)).statuses
