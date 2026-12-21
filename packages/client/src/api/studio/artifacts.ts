import { request } from '../client'
import type { Artifact, ArtifactComment, ArtifactStack, ArtifactType, CheckResult } from '../../../../shared/artifacts'

/** Artifacts (docs/artifacts.md): what chats made, and the types they make them from. */
const base = '/api/studio/artifacts'
const one = (id: string) => `${base}/${encodeURIComponent(id)}`

export interface ArtifactsStatus { artifacts: Artifact[]; types: ArtifactType[]; feeds: string[]; canEditTypes: boolean }
export interface ArtifactPreview { stack: ArtifactStack; compiled: string; passed: boolean; checks: CheckResult[]; data: unknown; dataError: string }
export interface ArtifactFields { type?: string; title?: string; content?: string; data?: string; feed?: string; note?: string }

export const fetchArtifacts = () => request<ArtifactsStatus>(base)
export const createArtifact = (fields: ArtifactFields) =>
  request<{ artifact: Artifact }>(base, { method: 'POST', body: JSON.stringify(fields) })
export const updateArtifact = (id: string, fields: ArtifactFields) =>
  request<{ artifact: Artifact }>(one(id), { method: 'PUT', body: JSON.stringify(fields) })
export const deleteArtifact = (id: string) => request<{ removed: true }>(one(id), { method: 'DELETE' })
export const revertArtifact = (id: string, version: number) =>
  request<{ artifact: Artifact }>(`${one(id)}/revert`, { method: 'POST', body: JSON.stringify({ version }) })
export const previewArtifact = (id: string) => request<ArtifactPreview>(`${one(id)}/preview`)
export const reportArtifactPreview = (id: string, ok: boolean, error = '') =>
  request<{ artifact: Artifact }>(`${one(id)}/seen`, { method: 'POST', body: JSON.stringify({ ok, error }) })
export const artifactToPhone = (id: string) =>
  request<{ widget: { id: string; title: string } }>(`${one(id)}/phone`, { method: 'POST' })
export const saveArtifactType = (id: string, type: Partial<ArtifactType>) =>
  request<{ type: ArtifactType }>(`${base}/types/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ type }) })
export const deleteArtifactType = (id: string) =>
  request<{ type: ArtifactType | null }>(`${base}/types/${encodeURIComponent(id)}`, { method: 'DELETE' })

// --- Notes: pins on the preview and asks on the whole artifact -----------------------

export interface NoteFields { text: string; x?: number; y?: number; target?: string; spot?: boolean }
const note = (id: string, cid: string) => `${one(id)}/notes/${encodeURIComponent(cid)}`

export const addArtifactNote = (id: string, fields: NoteFields) =>
  request<{ artifact: Artifact; note: ArtifactComment }>(`${one(id)}/notes`, { method: 'POST', body: JSON.stringify(fields) })
export const replyArtifactNote = (id: string, cid: string, text: string) =>
  request<{ artifact: Artifact }>(`${note(id, cid)}/reply`, { method: 'POST', body: JSON.stringify({ text }) })
export const markArtifactNote = (id: string, cid: string, done: boolean) =>
  request<{ artifact: Artifact }>(`${note(id, cid)}/done`, { method: 'POST', body: JSON.stringify({ done }) })
export const deleteArtifactNote = (id: string, cid: string) =>
  request<{ artifact: Artifact }>(note(id, cid), { method: 'DELETE' })
/** Sends every new note to the chat that made it (or `chat`, one of yours). */
export const sendArtifactNotes = (id: string, chat?: string) =>
  request<{ artifact: Artifact; sent: number; chat: string }>(`${one(id)}/notes/send`, { method: 'POST', body: JSON.stringify(chat ? { chat } : {}) })
export const fetchArtifact = (id: string) => request<{ artifact: Artifact }>(one(id))
