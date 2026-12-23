import { applySupplementalEdits, readSupplementalEdits, supplementalSections } from './supplemental-routing'
import { readConfigYamlForProfile } from '../../public/provider-config'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { chmod, copyFile, constants, mkdir } from 'node:fs/promises'
import YAML from 'js-yaml'
import { config } from '../../public/config'
import { safeFileStore } from '../../public/safe-file-store'
import { bindInternalModelSession, internalModelCredential, providerProfileDir, providerSourceDir, providerAccountHome } from './account-store'
import { canonicalProviderId, providerRouteNamespace, qualifyModelRoute, logicalModelSelection } from './model-routes'

interface Group { provider: string; models: string[]; base_url?: string }
let modelGroups: ((profile: string) => Promise<Group[]>) | undefined
let beforeProjection: ((profile: string) => Promise<unknown>) | undefined
/** `before` may move a Profile's selection first (e.g. Hermes's own llama.cpp default onto its gateway Provider). */
export const configureProviderProjection = (resolver: NonNullable<typeof modelGroups>, before?: (profile: string) => Promise<unknown>) => {
  modelGroups = resolver
  beforeProjection = before
}
export const studioModelGatewayUrl = () => `http://127.0.0.1:${config.port}/api/ekko-studio/models/v1`

const projectionDisabled = () => process.env.HERMES_WEB_UI_DISABLE_PROVIDER_PROJECTION === '1'

function parse(raw: string | undefined): Record<string, any> {
  if (!raw?.trim()) return {}
  let value: unknown
  try { value = YAML.load(raw, { json: true }) } catch { throw new Error('Invalid Hermes configuration') }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid Hermes configuration')
  return value as Record<string, any>
}

export async function synchronizeHermesProvider(profile: string): Promise<void> {
  if (projectionDisabled()) return
  if (!modelGroups) throw new Error('Provider projection is not configured')
  if (beforeProjection) await beforeProjection(profile).catch(error => console.warn(`[providers] ${profile}: ${error?.message || error}`))
  const dir = providerProfileDir(profile)
  const cfg = await readConfigYamlForProfile(profile)
  const edits = await readSupplementalEdits(profile)
  const credential = await internalModelCredential(profile)
  const catalog = await safeFileStore.readText(join(providerAccountHome(), 'catalog.json')).catch(() => '')
  const stamp = createHash('sha256').update(JSON.stringify([cfg, edits, catalog, credential.token, studioModelGatewayUrl()])).digest('hex')
  const marker = join(dir, 'projection.json')
  const sourceConfig = parse(await safeFileStore.readText(join(providerSourceDir(profile), 'config.yaml')).catch(() => ''))
  // Hermes can rewrite its own main model (e.g. its Local models "activate" or
  // `hermes model`); Studio's selection stays the source of truth, so re-project then.
  const sourceProvider = typeof sourceConfig.model === 'object' && sourceConfig.model ? String(sourceConfig.model.provider || '') : ''
  if (await safeFileStore.readText(marker).catch(() => '') === stamp
    && sourceConfig.providers?.ekkostudio?.api_key === credential.token
    && (!sourceProvider || ['ekkostudio', 'custom:ekkostudio', 'moa'].includes(sourceProvider))) return
  const groups = (await modelGroups(profile)).filter(group => group.provider !== 'moa' && !['ekkostudio', 'custom:ekkostudio'].includes(group.provider))
  const models: string[] = []
  for (const group of groups) for (const model of group.models) models.push(qualifyModelRoute(await providerRouteNamespace(profile, group.provider), model))
  const selection = typeof cfg.model === 'object' && cfg.model ? cfg.model : {}
  const defaultModel = String(typeof cfg.model === 'string' ? cfg.model : selection.default || '')
  let defaultProvider = String(selection.provider || '')
  if (defaultProvider !== 'moa' && !groups.some(group => group.provider === defaultProvider && group.models.includes(defaultModel))) {
    const found = groups.find(group => group.models.includes(defaultModel) && (!selection.base_url || group.base_url === selection.base_url))
    if (found) defaultProvider = found.provider
  }
  let routedDefault = defaultModel
  if (defaultProvider && defaultModel && defaultProvider !== 'moa') routedDefault = qualifyModelRoute(await providerRouteNamespace(profile, defaultProvider), defaultModel)
  const src = providerSourceDir(profile)
  const configPath = join(src, 'config.yaml')
  const envPath = join(src, '.env')
  const authPath = join(src, 'auth.json')
  const anthropicPath = join(src, '.anthropic_oauth.json')
  const projectRoutes = async (value: any): Promise<any> => {
    if (Array.isArray(value)) return Promise.all(value.map(projectRoutes))
    if (!value || typeof value !== 'object') return value
    const projected = Object.fromEntries(await Promise.all(Object.entries(value).map(async ([key, entry]) => [key, await projectRoutes(entry)])))
    if (typeof value.model === 'string' && value.model && value.provider !== 'moa' && value.provider !== 'auto') {
      const provider = value.provider && value.provider !== 'auto' ? value.provider : defaultProvider
      if (provider && provider !== 'moa') Object.assign(projected, { provider: 'ekkostudio',
        model: qualifyModelRoute(await providerRouteNamespace(profile, provider), value.model),
        base_url: studioModelGatewayUrl(), api_key: credential.token, api_mode: 'codex_responses' })
    }
    return projected
  }
  if (!await safeFileStore.readText(marker).catch(() => '')) await keepPreGatewayCopy(src)
  const importedEnv = await safeFileStore.readText(join(providerAccountHome(), '.env')).catch(() => '')
  const envKeys = new Set(importedEnv.split(/\r?\n/).filter(Boolean).map(line => line.trim().split('=', 1)[0].trim()))
  await safeFileStore.updateTexts([configPath, envPath, authPath, anthropicPath, marker], async current => {
    const original = parse(current[configPath])
    for (const section of supplementalSections) {
      const projected = await applySupplementalEdits(original[section], cfg[section], edits[section], projectRoutes)
      if (projected === undefined) delete original[section]
      else original[section] = projected
    }
    // Existing auxiliary routes still need their original provider definitions
    // and credentials. Keep those dependencies until users choose to migrate.
    const keepLegacy = defaultProvider === 'moa' || supplementalSections.some(section => {
      const value = original[section]
      return value && typeof value === 'object' && Object.keys(value).length > 0
    })
    const previousModel = typeof original.model === 'object' && original.model ? original.model : {}
    const { base_url, api_key, api_mode, ...modelOptions } = { ...previousModel, ...selection }
    if (!keepLegacy) delete original.custom_providers
    original.providers = { ...(keepLegacy ? original.providers : {}), ekkostudio: { name: 'ekkostudio', base_url: studioModelGatewayUrl(), api_key: credential.token,
      api_mode: 'codex_responses', models: [...new Set(models)], extra_headers: { 'User-Agent': 'hermes-agent', 'x-studio-profile': profile } } }
    original.model = { ...modelOptions, provider: defaultProvider === 'moa' ? 'moa' : 'ekkostudio', default: routedDefault }
    if (keepLegacy) return { files: { [configPath]: YAML.dump(original, { lineWidth: -1, noRefs: true }), [marker]: stamp }, result: undefined }
    const env = String(current[envPath] || '').split(/\r?\n/).filter(line => !envKeys.has(line.trim().split('=', 1)[0].trim())).join('\n')
    const auth = JSON.parse(current[authPath] || '{}')
    delete auth.providers
    delete auth.credential_pool
    delete auth.active_provider
    return { files: { [configPath]: YAML.dump(original, { lineWidth: -1, noRefs: true }), [envPath]: env, [authPath]: JSON.stringify(auth, null, 2), [anthropicPath]: '{}\n', [marker]: stamp }, result: undefined }
  }, { backup: false })
  await Promise.all([configPath, marker].map(path => chmod(path, 0o600)))
}

/**
 * Before Studio first points a Hermes profile at its model gateway, keep Hermes's
 * own files beside it (`pre-studio-gateway/`): copying them back lets an older
 * Studio, or Hermes on its own, use the profile's providers again.
 */
async function keepPreGatewayCopy(profileDir: string): Promise<void> {
  const dir = join(profileDir, 'pre-studio-gateway')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  for (const name of ['config.yaml', '.env', 'auth.json']) {
    await copyFile(join(profileDir, name), join(dir, name), constants.COPYFILE_EXCL)
      .then(() => chmod(join(dir, name), 0o600))
      .catch((error: any) => { if (!['EEXIST', 'ENOENT'].includes(error?.code)) throw error })
  }
}

export async function hermesGatewaySelection(profile: string, provider: string, model: string, sessionId?: string) {
  const selected = logicalModelSelection(profile, provider, model)
  if (projectionDisabled() || selected.provider === 'moa') return { model: selected.model, provider: selected.provider }
  await synchronizeHermesProvider(profile)
  const credential = await internalModelCredential(profile)
  const routedModel = qualifyModelRoute(await providerRouteNamespace(profile, selected.provider), selected.model)
  const token = sessionId ? bindInternalModelSession(credential, profile, sessionId) : credential.token
  return { provider: 'ekkostudio', model: routedModel,
    gateway_runtime: { provider: 'custom', api_mode: 'codex_responses', base_url: studioModelGatewayUrl(), api_key: token } }
}

/**
 * The model for a request that names only a Provider: the profile's default when
 * it is on that Provider. Hermes knows a Studio Provider only through the gateway
 * route, which needs a model, so without one the person is asked to pick (Hermes
 * would answer "Unknown provider"). Null when the Provider is Hermes's own to resolve.
 */
export async function defaultGatewayModel(profile: string, provider: string): Promise<string | null> {
  if (projectionDisabled()) return null
  const wanted = canonicalProviderId(profile, provider)
  const cfg = await readConfigYamlForProfile(profile)
  if (!Object.hasOwn(cfg.providers || {}, wanted)) return null
  const selection = typeof cfg.model === 'object' && cfg.model ? cfg.model : {}
  const model = String(selection.default || '').trim()
  if (model && canonicalProviderId(profile, String(selection.provider || '')) === wanted) return model
  throw new Error(`This chat has no model set, and profile "${profile}" has no default model on ${wanted.replace(/^custom:/, '')}. Pick a model for the chat, or set the profile's default model.`)
}

/**
 * A Provider/model as Hermes's gateway route (`ekkostudio` + qualified model),
 * without re-projecting (callers may run during a projection). Null when the
 * Provider is not one of the account's Providers (deleted, or MoA).
 */
export async function hermesGatewayRoute(profile: string, provider: string, model: string): Promise<{ provider: 'ekkostudio'; model: string } | null> {
  const selected = logicalModelSelection(profile, provider, model)
  if (selected.provider === 'moa') return null
  const cfg = await readConfigYamlForProfile(profile)
  if (!Object.hasOwn(cfg.providers || {}, selected.provider)) return null
  return { provider: 'ekkostudio', model: qualifyModelRoute(await providerRouteNamespace(profile, selected.provider), selected.model) }
}
