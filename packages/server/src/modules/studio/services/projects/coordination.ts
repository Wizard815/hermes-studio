import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { getWebUiHome } from '../../public/config'

/**
 * Switches for the coordination extras beyond each project's own coordinator
 * (docs/lite-coordinators.md#switches): the overall Lite coordinator and the
 * chat Boards (sidebar Boards page, All chats, ekko_studio_use_board). Project
 * coordinators and project boards are not affected. Kept in
 * HERMES_WEB_UI_HOME/projects/coordination.json.
 */
export interface CoordinationSettings {
  /** The overall Lite coordinator chat that routes to projects. */
  overall: boolean
  /** Chat boards: the Boards page, All chats and the agents' board tool. */
  boards: boolean
  /** The overall coordinator's chat, '' until it is first opened. */
  overallSessionId: string
}

const DEFAULTS: CoordinationSettings = { overall: true, boards: true, overallSessionId: '' }

let pathOverride: string | null = null
let cache: { path: string; value: CoordinationSettings } | null = null

/** Tests point it at a temp file. */
export function setCoordinationPath(path: string | null): void {
  pathOverride = path
  cache = null
}

function filePath(): string {
  return pathOverride || join(getWebUiHome(), 'projects', 'coordination.json')
}

function sanitize(raw: any): CoordinationSettings {
  return {
    overall: raw?.overall !== false,
    boards: raw?.boards !== false,
    overallSessionId: typeof raw?.overallSessionId === 'string' ? raw.overallSessionId.slice(0, 200) : '',
  }
}

export function readCoordination(): CoordinationSettings {
  const path = filePath()
  if (cache?.path === path) return { ...cache.value }
  let value = { ...DEFAULTS }
  try { value = sanitize(JSON.parse(readFileSync(path, 'utf8'))) } catch { /* no file yet: defaults */ }
  cache = { path, value }
  return { ...value }
}

function write(value: CoordinationSettings): CoordinationSettings {
  const path = filePath()
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 })
  renameSync(tmp, path)
  cache = { path, value }
  return { ...value }
}

/** `{ overall?, boards? }`: booleans only. */
export function saveCoordination(input: unknown): CoordinationSettings {
  const body = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const next = readCoordination()
  for (const key of ['overall', 'boards'] as const) {
    if (body[key] === undefined) continue
    if (typeof body[key] !== 'boolean') throw Object.assign(new Error(`${key} must be true or false`), { status: 400 })
    next[key] = body[key] as boolean
  }
  return write(next)
}

export function setOverallSession(sessionId: string): CoordinationSettings {
  return write({ ...readCoordination(), overallSessionId: sessionId })
}

/** Refuse board work when Boards are switched off. */
export function requireBoards(): void {
  if (!readCoordination().boards) throw Object.assign(new Error('Boards are switched off in Studio. Turn them on in Projects → Coordination.'), { status: 409 })
}
