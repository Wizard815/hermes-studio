// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { reactive } from 'vue'

const mocks = vi.hoisted(() => ({
  openChatInHerdr: vi.fn(async (_id: string) => undefined),
  returnChatToStudio: vi.fn(async (_id: string) => undefined),
  superAdmin: { value: true },
}))

const chat = reactive<any>({
  activeSessionId: 'chat-1',
  activeSession: { id: 'chat-1', source: 'cli', title: 'Old Hermes chat', messages: [] },
  runtimeMode: 'hermes',
  isStreaming: false,
  isAborting: false,
  activeMessageReference: null,
  cancelledAttachmentDrafts: new Map(),
  sendMessage: vi.fn(),
  stopStreaming: vi.fn(),
  clearMessageReference: vi.fn(),
  setSessionReasoningEffort: vi.fn(),
})
const herdr = reactive({ enabled: true, elevated: [] as string[], isElevated(id: string) { return this.elevated.includes(id) } })

vi.mock('naive-ui', async importOriginal => ({
  ...(await importOriginal<typeof import('naive-ui')>()),
  useMessage: () => ({ error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() }),
  useDialog: () => ({ warning: vi.fn(), info: vi.fn(), error: vi.fn(), success: vi.fn(), create: vi.fn() }),
}))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key, locale: { value: 'en' } }) }))
vi.mock('@/stores/hermes/chat', () => ({ useChatStore: () => chat }))
vi.mock('@/stores/hermes/herdr', () => ({ useHerdrStore: () => herdr }))
vi.mock('@/stores/hermes/app', () => ({ useAppStore: () => reactive({ selectedProvider: '', selectedModel: '', modelGroups: [], profileModelGroups: [] }) }))
vi.mock('@/stores/hermes/profiles', () => ({ useProfilesStore: () => reactive({ activeProfileName: 'default' }) }))
vi.mock('@/stores/hermes/settings', () => ({ useSettingsStore: () => reactive({ display: {} }) }))
vi.mock('@/api/studio/sessions', () => ({ fetchContextLength: vi.fn(async () => ({ context_length: 0 })) }))
vi.mock('@/api/hermes/model-context', () => ({ setModelContext: vi.fn() }))
vi.mock('@/api/hermes/skills', () => ({ fetchSkills: vi.fn(async () => []) }))
vi.mock('@/api/hermes/skill-bundles', () => ({ fetchSkillBundles: vi.fn(async () => []), deleteSkillBundleApi: vi.fn() }))
vi.mock('@/api/client', () => ({ isStoredSuperAdmin: () => mocks.superAdmin.value }))
vi.mock('@/utils/mission-url', () => ({ openChatInHerdr: mocks.openChatInHerdr, returnChatToStudio: mocks.returnChatToStudio }))
vi.mock('@/api/coding-agents/herdr', () => ({}))
vi.mock('@/api/coding-agents', () => ({}))
vi.mock('@/api/studio/orb', () => ({}))

import ChatInput from '@/components/hermes/chat/ChatInput.vue'

const stubs = { VoiceDialogueControls: true, BundleCreateModal: true, ImagePreviewOverlay: true, ScreenshotButton: true }

describe('``` in the chat box', () => {
  it('opens a code block where Enter is a new line and Ctrl+Enter sends', async () => {
    chat.sendMessage.mockClear()
    const wrapper = mount(ChatInput, { global: { stubs } })
    await flushPromises()
    const textarea = wrapper.find('textarea')
    await textarea.setValue('```')
    expect(textarea.element.value).toBe('```\n\n```')
    expect(textarea.element.selectionStart).toBe(4)
    await textarea.trigger('keydown', { key: 'Enter' })
    expect(chat.sendMessage).not.toHaveBeenCalled()
    await textarea.trigger('keydown', { key: 'Enter', ctrlKey: true })
    await flushPromises()
    expect(chat.sendMessage).toHaveBeenCalledWith('```\n\n```', undefined)
  })
})
