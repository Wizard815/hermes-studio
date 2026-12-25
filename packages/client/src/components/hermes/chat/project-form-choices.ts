import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { fetchAvailableModels, type AvailableModelGroup } from '@/api/hermes/system'
import { fetchGithubRepos, type RepoLists } from '@/api/studio/repo-pack'
import { providerModelApiMode } from '@/utils/codingAgentProviders'

/** The Lite model value for the decision logic: word rules and a reranker, no chat model. */
export const LITE_LOGIC = 'ranker'
/** The decision logic with the bge ranker scoring the threads. */
export const LITE_LOGIC_BGE = 'ranker-bge'
const LOGIC = [LITE_LOGIC, LITE_LOGIC_BGE]

/** The New project form's lists: repos of the signed-in accounts, and Lite's choices. */
export function useProjectFormChoices(form: { liteModel: string; liteProvider: string }) {
  const { t } = useI18n()
  const repos = ref<RepoLists | null>(null)
  const reposError = ref('')
  const reposLoading = ref(false)
  const groups = ref<AvailableModelGroup[]>([])

  async function loadRepos() {
    reposLoading.value = true
    reposError.value = ''
    try { repos.value = await fetchGithubRepos() } catch (error: any) {
      repos.value = null
      reposError.value = error?.message || String(error)
    } finally { reposLoading.value = false }
  }
  async function loadModels() {
    try { groups.value = (await fetchAvailableModels()).groups || [] } catch { groups.value = [] }
  }

  const repoOptions = computed(() => {
    const github = (repos.value?.repos || []).map(repo => ({ label: repo.fullName, value: `https://github.com/${repo.fullName}.git` }))
    const forge = (repos.value?.forge?.repos || []).map(repo => ({ label: repo.fullName, value: repo.cloneUrl }))
    return [
      ...(github.length ? [{ type: 'group' as const, label: 'GitHub', key: 'github', children: github }] : []),
      ...(forge.length ? [{ type: 'group' as const, label: t('projects.forge.home'), key: 'forge', children: forge }] : []),
    ]
  })

  /** Why the list is short or empty: an account that failed, or none signed in. */
  const repoNotes = computed(() => {
    if (reposError.value) return [t('projectPicker.reposFailed', { name: 'Studio', error: reposError.value })]
    const lists = repos.value
    if (!lists) return []
    const failed = [['GitHub', lists.error], [t('projects.forge.home'), lists.forge?.error]]
      .filter(([, error]) => error)
      .map(([name, error]) => t('projectPicker.reposFailed', { name, error }))
    return failed.length ? failed : lists.connected || lists.forge?.connected ? [] : [t('projectPicker.noAccounts')]
  })

  /** Chat models of connected providers that a plain chat completion can reach. */
  const liteGroups = computed(() => groups.value.filter(group => group.provider !== 'moa').map(group => ({
    type: 'group' as const,
    label: group.label,
    key: group.provider,
    children: (group.models || [])
      .filter(model => !group.model_meta?.[model]?.disabled && (providerModelApiMode(group, model) || 'chat_completions') === 'chat_completions')
      .map(model => ({ label: model, value: JSON.stringify([group.provider, model]) })),
  })).filter(group => group.children.length))

  const liteValue = computed(() => LOGIC.includes(form.liteModel) || !form.liteModel ? form.liteModel : JSON.stringify([form.liteProvider, form.liteModel]))

  const liteOptions = computed(() => {
    // A model typed in before, or one whose provider is gone: still shown, so saving keeps it.
    const listed = !form.liteModel || LOGIC.includes(form.liteModel) || liteGroups.value.some(group => group.children.some(item => item.value === liteValue.value))
    return [
      { label: t('liteCoordinators.decisionLogic'), value: LITE_LOGIC },
      { label: t('liteCoordinators.decisionBge'), value: LITE_LOGIC_BGE },
      // A project saved with no model keeps Studio's default until another is picked.
      ...(form.liteModel ? [] : [{ label: t('liteCoordinators.studioDefault'), value: '' }]),
      ...(listed ? [] : [{ label: form.liteModel, value: liteValue.value }]),
      ...liteGroups.value,
    ]
  })

  function pickLite(value: string) {
    const [provider, model] = LOGIC.includes(value) || !value ? ['', value] : JSON.parse(value) as [string, string]
    form.liteProvider = provider
    form.liteModel = model
  }

  return { repoOptions, repoNotes, reposLoading, loadRepos, liteOptions, liteValue, pickLite, loadModels }
}
