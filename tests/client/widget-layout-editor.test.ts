// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))

import WidgetLayoutEditor from '@/components/hermes/settings/WidgetLayoutEditor.vue'
import { sanitizeCustom, type CustomLayout } from '../../packages/shared/widget-layout'

const layout = () => sanitizeCustom({
  layout: { type: 'column', children: [{ type: 'text', text: 'Hi' }, { type: 'button', text: '+', action: { do: 'counter.add', counter: 'water' } }] },
  counters: { water: { goal: 8, daily: true } },
})!

function editor(selected = '0') {
  return mount(WidgetLayoutEditor, { props: { modelValue: layout(), selected } })
}

describe('widget hand editor', () => {
  it('lists every piece and picks one', async () => {
    const wrapper = editor()
    expect(wrapper.find('[data-testid="widgets-piece-0"]').text()).toContain('widgets.types.column')
    expect(wrapper.find('[data-testid="widgets-piece-0.1"]').text()).toContain('widgets.types.button · +')
    await wrapper.find('[data-testid="widgets-piece-0.1"]').trigger('click')
    expect(wrapper.emitted('update:selected')![0]).toEqual(['0.1'])
  })

  it('changes the picked piece’s text', async () => {
    const wrapper = editor('0.0')
    await wrapper.find('[data-testid="widgets-piece-text"] input').setValue('Hello')
    const next = wrapper.emitted('update:modelValue')!.at(-1)![0] as CustomLayout
    expect(next.layout.children![0].text).toBe('Hello')
  })

  it('removes a piece and picks its parent; the outermost cannot be removed', async () => {
    const wrapper = editor('0.0')
    await wrapper.find('[data-testid="widgets-piece-remove"]').trigger('click')
    expect((wrapper.emitted('update:modelValue')![0][0] as CustomLayout).layout.children).toHaveLength(1)
    expect(wrapper.emitted('update:selected')![0]).toEqual(['0'])
    expect(editor('0').find('[data-testid="widgets-piece-remove"]').attributes('disabled')).toBeDefined()
  })

  it('adds a counter with a free name', async () => {
    const wrapper = editor()
    await wrapper.find('[data-testid="widgets-add-counter"]').trigger('click')
    const next = wrapper.emitted('update:modelValue')![0][0] as CustomLayout
    expect(Object.keys(next.counters)).toEqual(['water', 'count1'])
  })

  it('shows a feed list’s row text and changes it', async () => {
    const custom = sanitizeCustom({ layout: { type: 'column', children: [{ type: 'list', source: 'feed.argos_schedule.models', item: '{{item.id}}' }] } })!
    const wrapper = mount(WidgetLayoutEditor, { props: { modelValue: custom, selected: '0.0', feeds: ['argos_schedule'] } })
    await wrapper.find('[data-testid="widgets-piece-item"] input').setValue('{{item.id}} · {{item.busy}} busy')
    const next = wrapper.emitted('update:modelValue')!.at(-1)![0] as CustomLayout
    expect(next.layout.children![0]).toMatchObject({ source: 'feed.argos_schedule.models', item: '{{item.id}} · {{item.busy}} busy' })
    expect(editor('0.0').find('[data-testid="widgets-piece-item"]').exists()).toBe(false)
  })

  it('shows the link picker for a link tap, and offers links only when there are some', async () => {
    const custom = sanitizeCustom({ layout: { type: 'column', children: [{ type: 'button', text: 'Plex', action: { do: 'link', link: 'plex' } }] } })!
    const wrapper = mount(WidgetLayoutEditor, { props: { modelValue: custom, selected: '0.0', links: [{ name: 'plex', about: 'Plex' }] } })
    expect(wrapper.find('[data-testid="widgets-piece-link"]').exists()).toBe(true)
    const actions = (wrapper.vm as any).actionOptions.map((o: any) => o.value)
    expect(actions).toContain('link')
    const none = mount(WidgetLayoutEditor, { props: { modelValue: layout(), selected: '0.1' } })
    expect((none.vm as any).actionOptions.map((o: any) => o.value)).not.toContain('link')
  })
})
