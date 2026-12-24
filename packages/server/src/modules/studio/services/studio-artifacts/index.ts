import { ArtifactsService, type ArtifactsDeps } from './service'

export { ArtifactsService, TOOL_ACTIONS } from './service'
export { ArtifactsFile, ArtifactsError } from './store'
export { checkArtifact } from './checks'
export { ArtifactAsk, asksForArtifact } from './ask'
export { GONE_PAGE, sharedCsp, sharedPage } from './shared-page'

/** Process-wide service; bootstrap/artifacts.ts sets it up. */
let service: ArtifactsService | null = null

export function configureArtifacts(deps: ArtifactsDeps): ArtifactsService {
  service = new ArtifactsService(deps)
  return service
}

export function getArtifacts(): ArtifactsService {
  if (!service) throw Object.assign(new Error('Artifacts are not set up'), { status: 503 })
  return service
}

export function closeArtifacts(): void { service = null }
