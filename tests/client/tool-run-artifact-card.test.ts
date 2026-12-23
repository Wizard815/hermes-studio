// @vitest-environment jsdom
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, expect, it, vi } from 'vitest'

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string, values?: { n?: number }) => values?.n ? `${key} ${values.n}` : key }) }))
vi.mock('../../packages/client/src/components/hermes/chat/MessageItem.vue', () => ({ default: { props: ['message', 'hideArtifact'], template: '<div class="item" :data-hidden="hideArtifact" />' } }))

import ToolRunCard from '../../packages/client/src/components/hermes/chat/ToolRunCard.vue'
import { useToolPanelStore } from '../../packages/client/src/stores/hermes/tool-panel'

beforeEach(() => setActivePinia(createPinia()))

const saved = (versions: number) => JSON.stringify({ id: 'a_dash000001', type: 'dashboard', title: 'House GPUs', link: '/artifacts?open=a_dash000001', versions })
const call = (id: string, toolStatus: string, toolResult: string) => ({
  id, role: 'tool', content: '', timestamp: 1, toolName: 'ekko_studio_use_toolset', toolStatus, toolResult,
  toolArgs: JSON.stringify({ action: 'call', tool: 'ekko_studio_use_artifacts', arguments: { action: 'update', arguments: {} } }),
})

it('a folded group of tool calls still shows one card for the artifact it changed, at its newest version', async () => {
  const tools = [call('1', 'error', 'Not saved'), call('2', 'done', saved(2)), call('3', 'done', saved(3))]
  const wrapper = mount(ToolRunCard, { props: { runId: 'r', tools: tools as any } })
  expect(wrapper.get('.tool-run-header').attributes('aria-expanded')).toBe('false')
  const cards = wrapper.findAll('[data-testid="artifact-card"]')
  expect(cards).toHaveLength(1)
  expect(cards[0].text()).toContain('artifacts.versionN 3')
  await cards[0].trigger('click')
  expect(useToolPanelStore().artifact?.id).toBe('a_dash000001')
})

it('a group that only failed shows no card', () => {
  const wrapper = mount(ToolRunCard, { props: { runId: 'r', tools: [call('1', 'error', 'Not saved')] as any } })
  expect(wrapper.find('[data-testid="artifact-card"]').exists()).toBe(false)
})
