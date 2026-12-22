// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key, locale: { value: 'en' } }) }))
vi.mock('naive-ui', async importOriginal => ({
  ...(await importOriginal<typeof import('naive-ui')>()),
  useMessage: () => ({ error: vi.fn(), success: vi.fn() }),
  useDialog: () => ({ warning: vi.fn() }),
}))

const makeWidget = vi.fn(async (_text: string, start?: any) => ({ widget: { ...start, title: `${start?.title}!` } }))
vi.mock('@/api/studio/widgets', async () => {
  const { WIDGET_TEMPLATES } = await import('../../packages/shared/widgets')
  return {
    fetchWidgets: vi.fn(async () => ({ widgets: [], templates: WIDGET_TEMPLATES, modelReady: true, house: { feeds: [], haEntities: false, haActions: [], links: [] } })),
    previewWidgets: vi.fn(async () => ({ widgets: [] })),
    makeWidget: (...args: any[]) => makeWidget(...(args as [string, any])),
    createWidget: vi.fn(), updateWidget: vi.fn(), deleteWidget: vi.fn(),
  }
})

import WidgetsSettings from '@/components/hermes/settings/WidgetsSettings.vue'

describe('changing a widget step by step', () => {
  it('sends the open widget and earlier asks, lists the asks, and undoes', async () => {
    const wrapper = mount(WidgetsSettings)
    await flushPromises()
    await wrapper.find('.widgets__tile').trigger('click')
    const title = () => (wrapper.find('[data-testid="widgets-field-title"] input').element as HTMLInputElement).value
    const first = title()
    await wrapper.find('[data-testid="widgets-change"] input').setValue('bigger')
    await wrapper.find('[data-testid="widgets-change-go"]').trigger('click')
    await flushPromises()
    expect(makeWidget.mock.calls[0][0]).toBe('bigger')
    expect(title()).toBe(`${first}!`)
    await wrapper.find('[data-testid="widgets-change"] input').setValue('purple')
    await wrapper.find('[data-testid="widgets-change-go"]').trigger('click')
    await flushPromises()
    expect(makeWidget.mock.calls[1][2]).toEqual(['bigger'])
    expect(wrapper.findAll('.widgets__asked li').map(li => li.text())).toEqual(['bigger', 'purple'])
    await wrapper.find('[data-testid="widgets-undo"]').trigger('click')
    expect(title()).toBe(`${first}!`)
    expect(wrapper.findAll('.widgets__asked li')).toHaveLength(1)
  })

  it('shows the hand editor for a custom template and picks pieces from the sketch', async () => {
    const wrapper = mount(WidgetsSettings)
    await flushPromises()
    const day = wrapper.findAll('.widgets__tile').find(tile => tile.text().includes('Today'))!
    await day.trigger('click')
    expect(wrapper.find('[data-testid="widgets-layout-editor"]').exists()).toBe(true)
    await wrapper.find('[data-testid="widgets-layout-sketch"] [data-node="0.1"]').trigger('click')
    expect(wrapper.find('[data-testid="widgets-piece-0.1"]').attributes('aria-selected')).toBe('true')
    await wrapper.find('[data-testid="widgets-mode-json"]').trigger('click')
    expect(wrapper.find('[data-testid="widgets-layout-json"]').exists()).toBe(true)
  })
})
