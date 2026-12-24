import { request } from '../client'
import type { Artifact, ArtifactStack, ArtifactType, CheckResult } from '../../../../shared/artifacts'

/** Artifacts (docs/artifacts.md): what chats made, and the types they make them from. */
const base = '/api/studio/artifacts'
const one = (id: string) => `${base}/${encodeURIComponent(id)}`

export interface ArtifactsStatus { artifacts: Artifact[]; types: ArtifactType[]; feeds: string[]; canEditTypes: boolean; sharing: boolean }
export interface ArtifactPreview { stack: ArtifactStack; compiled: string; passed: boolean; checks: CheckResult[]; data: unknown; dataError: string; links?: Array<{ name: string; about: string }> }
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
/** `shareBase`: where links open (HERMES_WEB_UI_PUBLIC_URL); empty = the address you use now. */
export const fetchArtifact = (id: string) => request<{ artifact: Artifact; sharing: boolean; shareBase: string }>(one(id))
export const shareArtifact = (id: string, days: number) =>
  request<{ artifact: Artifact }>(`${one(id)}/share`, { method: 'POST', body: JSON.stringify({ days }) })
export const unshareArtifact = (id: string) => request<{ artifact: Artifact }>(`${one(id)}/share`, { method: 'DELETE' })
