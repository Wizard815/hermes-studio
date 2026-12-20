// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import WidgetLayoutPreview from '@/components/hermes/settings/WidgetLayoutPreview.vue'
import { sanitizeCustom, sketchNode } from '../../packages/shared/widget-layout'
import { WIDGET_TEMPLATES } from '../../packages/shared/widgets'

describe('custom widget layout preview', () => {
  it('draws a template sketch with its pieces and no house data', () => {
    const day = WIDGET_TEMPLATES.find(template => template.id === 'day')!
    const custom = sanitizeCustom(day.draft.custom)!
    const wrapper = mount(WidgetLayoutPreview, { props: { node: sketchNode(custom.layout, '0', 0) } })
    expect(wrapper.findAll('.wl--text').length).toBeGreaterThan(3)
    expect(wrapper.find('.wl--button').text()).toBe('+ Cup')
    expect(wrapper.find('.wl__bar-fill').attributes('style')).toContain('50%')
    // Bindings stay as written before the widget is saved.
    expect(wrapper.text()).toContain('{{next.title}}')
    expect(wrapper.find('.wl--row .wl--spacer').exists()).toBe(true)
  })

  it('draws lists, sparklines and named colours only', () => {
    const custom = sanitizeCustom({
      layout: { type: 'column', children: [
        { type: 'spark', values: 'feed.argos.history', color: 'teal' },
        { type: 'list', source: 'shop' },
        { type: 'text', text: 'x', color: 'url(javascript:alert(1))' },
      ] },
      lists: { shop: { source: 'studio' } },
    })!
    const wrapper = mount(WidgetLayoutPreview, { props: { node: sketchNode(custom.layout) } })
    expect(wrapper.find('.wl__spark path').attributes('d')).toMatch(/^M0,/)
    expect(wrapper.findAll('.wl__list li')).toHaveLength(3)
    expect(wrapper.find('.wl__list').text()).toContain('☐')
    expect(wrapper.html()).not.toContain('javascript')
  })
})

describe('preview colours', () => {
  it('draws Android #AARRGGBB colours (glass) as see-through white, not cyan', () => {
    const wrapper = mount(WidgetLayoutPreview, { props: { node: { id: '0', type: 'chip', text: 'x', bg: 'glass' } } })
    expect(wrapper.attributes('style')).toContain('--node-fill: rgba(255, 255, 255, 0.20)')
  })
})
