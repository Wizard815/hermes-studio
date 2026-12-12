import { test, expect } from '@playwright/test'
import { resolve } from 'node:path'

test.use({ deviceScaleFactor: process.env.SHOT_DIR ? 2 : 1 })

test('new chat: the board switch keeps the chat off All chats, and is remembered', async ({ page }) => {
  const edits: any[] = []
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.routeWebSocket('**/socket.io/**', () => {})
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const path = new URL(route.request().url()).pathname
    let json: any = {}
    if (path === '/api/studio/chat-board/person/edit') { edits.push(route.request().postDataJSON()); json = { board: {} } }
    else if (path === '/api/agents/availability') json = { agents: [{ id: 'codex', installed: true, available: true, source: 'user-cli' }] }
    else if (path === '/api/auth/me') json = { user: { id: 1, username: 'fixture', role: 'super_admin' } }
    else if (path === '/api/hermes/profiles') json = { profiles: [{ name: 'default', active: true }] }
    else if (path.endsWith('/session-categories')) json = { categories: [] }
    else if (path.endsWith('/sessions')) json = { sessions: [] }
    else if (path.endsWith('/directories')) json = { directories: [] }
    return route.fulfill({ json })
  })
  const entry = '/@fs/' + resolve('tests/e2e/fixtures/new-chat-credentials.ts').replace(/^\//, '')
  await page.route('**/__new_chat_board__*', route => route.fulfill({ contentType: 'text/html', body: `<div id="app"></div><script type="module" src="${entry}"></script>` }))
  await page.goto('/__new_chat_board__?configured=1')
  await page.getByRole('button', { name: 'New Chat', exact: true }).click()
  const toggle = page.getByTestId('new-chat-all-board')
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await expect(toggle).toBeEnabled()
  if (process.env.SHOT_DIR) await page.waitForTimeout(800)
  if (process.env.SHOT_DIR) await page.locator('.new-chat-config-bar').screenshot({ path: `${process.env.SHOT_DIR}/new-chat-board-on.png` })
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  if (process.env.SHOT_DIR) {
    await page.screenshot({ path: `${process.env.SHOT_DIR}/new-chat-board-off.png` })
    await page.locator('.new-chat-config-bar').screenshot({ path: `${process.env.SHOT_DIR}/new-chat-board-off-bar.png` })
  }
  await page.locator('.new-chat-compose textarea').fill('a chat off the board')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect.poll(() => edits).toEqual([{ board: 'All chats', off: ['created'] }])
  // Remembered on this device.
  await page.reload()
  await page.getByRole('button', { name: 'New Chat', exact: true }).click()
  await expect(page.getByTestId('new-chat-all-board')).toHaveAttribute('aria-pressed', 'false')
  expect(errors).toEqual([])
})
