import { beforeEach, describe, expect, it, vi } from 'vitest'

// getmytools for Hermes chats (docs/getmytools.md): the profile switch behind /getmytools and Settings → Tools.
const store: Record<string, Record<string, any>> = {}
vi.mock('../../packages/server/src/modules/studio/public/provider-config', () => ({
  readConfigYamlForProfile: async (profile: string) => structuredClone(store[profile] || {}),
  updateConfigYamlForProfile: async (profile: string, updater: (config: Record<string, any>) => Record<string, any>) => {
    store[profile] = await updater(structuredClone(store[profile] || {}))
  },
}))

const { cleanGetMyTools, getMyToolsCommand, readGetMyTools } = await import('../../packages/server/src/modules/studio/services/getmytools')

describe('getmytools switch', () => {
  beforeEach(() => { for (const key of Object.keys(store)) delete store[key] })

  it('/getmytools alone toggles it for the profile and writes on/off strings Hermes reads', async () => {
    store.rea = { tools: { tool_search: { enabled: 'off' } } }
    const on = await getMyToolsCommand('rea', '', true)
    expect(on.ok).toBe(true)
    expect(on.message).toContain('getmytools is on for rea')
    expect(store.rea.tools).toEqual({ tool_search: { enabled: 'off' }, getmytools: { enabled: 'on', model: '', max: 3, mode: 'full', ranker_model: '', ranker_url: '', ranker_check: '' } })
    const off = await getMyToolsCommand('rea', '', true)
    expect(off.message).toContain('off for rea')
    expect(store.rea.tools.getmytools.enabled).toBe('off')
  })

  it('max and model are checked; unknown words get the usage line', async () => {
    expect((await getMyToolsCommand('default', 'max 9', true)).ok).toBe(false)
    expect((await getMyToolsCommand('default', 'max 2', true)).settings?.max).toBe(2)
    expect((await getMyToolsCommand('default', 'model gemma-4-26b', true)).settings?.model).toBe('gemma-4-26b')
    expect((await getMyToolsCommand('default', 'sideways', true)).message).toContain('Use /getmytools')
    expect(await readGetMyTools('default')).toMatchObject({ enabled: false, model: 'gemma-4-26b', max: 2, mode: 'full' })
  })

  it('lite needs a ranker model, keeps a hand-set key env, and full switches back', async () => {
    expect((await getMyToolsCommand('default', 'lite', true)).message).toContain('Lite needs a ranker model')
    store.default = { tools: { getmytools: { enabled: 'on', ranker_key_env: 'ARGOS_API_KEY' } } }
    const lite = await getMyToolsCommand('default', 'lite qwen3-reranker-0.6b', true)
    expect(lite.ok).toBe(true)
    expect(lite.message).toContain('a ranker (qwen3-reranker-0.6b on the profile\'s model server)')
    expect(store.default.tools.getmytools).toMatchObject({ mode: 'lite', ranker_model: 'qwen3-reranker-0.6b', ranker_key_env: 'ARGOS_API_KEY' })
    expect((await getMyToolsCommand('default', 'full', true)).settings?.mode).toBe('full')
    expect(cleanGetMyTools({ mode: 'lite', ranker_url: 'file:///etc/passwd', ranker_check: 'a\nb' })).toMatchObject({ mode: 'lite', rankerUrl: '', rankerCheck: '' })
  })

  it('only a super admin may change it; anyone may ask its status', async () => {
    const refused = await getMyToolsCommand('default', 'on', false)
    expect(refused.ok).toBe(false)
    expect(refused.message).toContain('Only a super admin')
    expect(store.default).toBeUndefined()
    expect((await getMyToolsCommand('default', 'status', false)).ok).toBe(true)
  })

  it('cleans what config.yaml holds: YAML booleans, a newline in the model, out-of-range max', () => {
    expect(cleanGetMyTools({ enabled: true, model: 'a\nb', max: 40 })).toMatchObject({ enabled: true, model: '', max: 5 })
    expect(cleanGetMyTools(undefined)).toEqual({ enabled: false, model: '', max: 3, mode: 'full', rankerModel: '', rankerUrl: '', rankerCheck: '' })
  })
})
