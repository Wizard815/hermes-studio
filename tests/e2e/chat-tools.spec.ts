import { test, expect, type Page } from '@playwright/test'
import { resolve } from 'node:path'

async function openFixture(page: Page) {
  const puts: Array<{ body: any }> = []
  const listProfiles: Array<string | null> = []
  const errors: string[] = []
  let off = { toolsets: ['browser'], mcp: [] as string[] }
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => { localStorage.setItem('hermes_locale', 'en'); localStorage.setItem('hermes_active_profile_name', 'default'); (window as any).__APP_VERSION__ = 'test' })
  await page.routeWebSocket('**/socket.io/**', () => {})
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname === '/api/studio/chat-tools/chats/chat-1') {
      if (request.method() === 'PUT') { off = request.postDataJSON(); puts.push({ body: off }); return route.fulfill({ json: off }) }
      return route.fulfill({ json: { ...off, profile: 'work' } })
    }
    if (url.pathname === '/api/hermes/mcp/chat-tools') {
      listProfiles.push(request.headers()['x-hermes-profile'] || null)
      return route.fulfill({ json: { ok: true,
        mcp: [{ name: 'faith', toolset: 'mcp-faith', tools: 122 }, { name: 'unraid', toolset: 'mcp-unraid', tools: 14 }],
        toolsets: [{ name: 'browser', description: 'Browser', tools: 9 }, { name: 'web', description: 'Web search', tools: 2 }] } })
    }
    return route.fulfill({ json: {} })
  })
  const entry = '/@fs/' + resolve('tests/e2e/fixtures/chat-tools.ts').replaceAll('\\', '/').replace(/^\//, '')
  await page.route('**/__chat_tools__*', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="app"></div><script type="module" src="${entry}"></script></body></html>` }))
  return { puts, listProfiles, errors }
}

test('Connectors turns MCP servers and Hermes tools off for one chat and back on', async ({ page }) => {
  const { puts, listProfiles, errors } = await openFixture(page)
  await page.goto('/__chat_tools__')
  const box = page.getByTestId('chat-connectors-modal')
  await expect(box).toContainText('Connectors for this chat')
  await expect(box).toContainText('Changes apply from the chat\'s next message')
  const servers = page.getByTestId('chat-connector-mcp')
  await expect(servers).toHaveCount(2)
  await expect(servers.first()).toContainText('faith')
  await expect(servers.first()).toContainText('122 tools')
  expect(listProfiles).toEqual(['work'])

  // Saved state: browser is off for this chat.
  const browser = page.getByTestId('chat-connector-toolset').filter({ hasText: 'browser' }).getByRole('switch')
  await expect(browser).toHaveAttribute('aria-checked', 'false')
  await expect(box.getByRole('status')).toHaveText('1 off')

  await servers.filter({ hasText: 'faith' }).getByRole('switch').click()
  await expect.poll(() => puts.at(-1)?.body).toEqual({ toolsets: ['browser'], mcp: ['faith'] })
  await expect(box.getByRole('status')).toHaveText('2 off')
  await expect.poll(() => page.evaluate(() => (window as any).__changed())).toBe(2)

  await page.getByTestId('chat-connectors-all-on').click()
  await expect.poll(() => puts.at(-1)?.body).toEqual({ toolsets: [], mcp: [] })
  await expect(browser).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByTestId('chat-connectors-all-on')).toBeDisabled()
  expect(errors).toEqual([])
})

test('the + menu in a Hermes chat opens above the box with files, repo, Connectors and reply style', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.routeWebSocket('**/socket.io/**', () => {})
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/studio/chat-tools/chats/session-a') return route.fulfill({ json: { toolsets: ['web'], mcp: [], profile: 'default' } })
    if (path === '/api/hermes/mcp/chat-tools') return route.fulfill({ json: { ok: true, mcp: [{ name: 'faith', tools: 122 }], toolsets: [{ name: 'web', tools: 2 }] } })
    return route.fulfill({ json: path === '/api/auth/me' ? { user: { id: 1, username: 'fixture', role: 'super_admin' } } : {} })
  })
  const entry = '/@fs/' + resolve('tests/e2e/fixtures/chat-pending-send.ts').replace(/^\//, '')
  await page.route('**/__plus_menu__', route => route.fulfill({ contentType: 'text/html', body: `<div id="app"></div><script type="module" src="${entry}"></script>` }))
  await page.goto('/__plus_menu__')
  // Like a real chat: the composer sits at the bottom with the messages above it.
  await page.addStyleTag({ content: '.chat-input-area { position: fixed !important; left: 0; right: 0; bottom: 0; }' })
  // The bar stays thin: no repo button or reply-style chip of its own.
  await expect(page.getByTestId('repo-pack-button')).toHaveCount(0)
  await expect(page.getByTestId('reply-style-chip')).toHaveCount(0)
  await page.getByTestId('composer-plus-menu').click()
  await expect(page.getByText('Attach files')).toBeVisible()
  // The menu opens above the composer box, never over the text.
  const composer = await page.locator('.input-wrapper').boundingBox()
  await expect.poll(async () => {
    const menu = await page.locator('.n-dropdown-menu.n-dropdown').boundingBox()
    return menu && composer ? Math.round(composer.y - (menu.y + menu.height)) : null
  }).toBeGreaterThanOrEqual(0)
  if (process.env.CHAT_TOOLS_SHOT) await page.screenshot({ path: process.env.CHAT_TOOLS_SHOT })
  await expect(page.getByText('Add a repo')).toBeVisible()
  // Reply style lives here now; the label says which one is on.
  await page.getByText('Emoji replies', { exact: true }).hover()
  await page.getByText('Caveman replies (short words)').click()
  await expect.poll(() => page.evaluate(() => localStorage.getItem('hermes_reply_style'))).toBe('caveman')
  await page.getByTestId('composer-plus-menu').click()
  await page.getByText('Connectors (1 off)').click()
  const box = page.getByTestId('chat-connectors-modal')
  await expect(box).toContainText('Connectors for this chat')
  await expect(page.getByTestId('chat-connector-mcp')).toContainText('faith')
  expect(errors).toEqual([])
})
