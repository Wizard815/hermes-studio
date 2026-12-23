import { expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ BrowserWindow: class {}, ipcMain: { handle: vi.fn() }, safeStorage: {} }))

const { workshopNodeTheme, workshopNodeHtml } = await import('../../packages/desktop/src/main/workshop-node-window')

it('follows Studio light and dark themes and their colors', () => {
  expect(workshopNodeTheme(null)).toBeNull()
  const light = workshopNodeTheme({ scheme: 'light', values: { text: 'rgb(29, 29, 29)', background: 'rgb(246, 245, 242)', font: '"Inter", system-ui, sans-serif', cardRadius: '12px' } })
  expect(light).toEqual({ scheme: 'light', values: { text: 'rgb(29, 29, 29)', background: 'rgb(246, 245, 242)', font: '"Inter", system-ui, sans-serif', cardRadius: '12px' } })
  expect(workshopNodeTheme({ scheme: 'anything', values: {} })?.scheme).toBe('dark')
})

it('drops theme values that are not plain colors, sizes or fonts', () => {
  const theme = workshopNodeTheme({ scheme: 'dark', values: {
    text: 'red; background: url(http://x)',
    background: 'url(http://evil/x.png)',
    card: '#232323',
    accent: '} body { display:none',
    unknown: '#fff',
  } })
  expect(theme?.values).toEqual({ card: '#232323' })
})

it('the page applies Studio theme tokens and keeps its own light/dark fallback', () => {
  const html = workshopNodeHtml()
  expect(html).toContain('applyTheme(theme)')
  expect(html).toContain('prefers-color-scheme:light')
  expect(html).toContain("default-src 'none'")
})
