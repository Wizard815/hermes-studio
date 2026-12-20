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
