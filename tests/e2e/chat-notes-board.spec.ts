import { test, expect, type Page } from '@playwright/test'
import { resolve } from 'node:path'

const TOKEN = `x.${Buffer.from(JSON.stringify({ role: 'super_admin' })).toString('base64url')}.y`

async function openFixture(page: Page, show: 'notes' | 'board') {
  const requests: Array<{ path: string; body: any }> = []
  const errors: string[] = []
  let notes = [{ label: 'rules', value: 'Short answers.', updated_at: 1, by: 'person' }, { label: 'facts', value: 'Argos on port 8082', updated_at: 2, by: 'agent' }]
  let boards: any[] = [{ id: 'all-1', name: 'All chats', kind: 'all', chats: [{ id: 'japan', title: 'Japan map' }], off: [], cards: 0 }, { id: 'b1', name: 'Games', kind: 'board', chats: [{ id: 'life', title: 'Auto-Life' }, { id: 'dnd', title: 'D&D kit' }], cards: 3 }]
  const lanes = [
    { chat: 'life', title: 'Auto-Life', member: true, cards: [{ id: 'c1', stage: 'owner', title: 'Push the two commits to GitHub', detail: '', waiting_on: null, created_at: 1, updated_at: 1, updated_by: 'agent' }] },
    { chat: 'dnd', title: 'D&D kit', member: true, cards: [
      { id: 'c2', stage: 'waiting', title: 'Switch the kit to the new engine', detail: 'All 97 checks pass.', waiting_on: 'life', waiting_on_title: 'Auto-Life', created_at: 2, updated_at: 2, updated_by: 'agent' },
      { id: 'c3', stage: 'done', title: 'Run the kit checks', detail: '', waiting_on: null, created_at: 3, updated_at: 3, updated_by: 'person' },
    ] },
  ]
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(token => { localStorage.setItem('hermes_locale', 'en'); localStorage.setItem('hermes_api_key', token); (window as any).__APP_VERSION__ = 'test' }, TOKEN)
  await page.routeWebSocket('**/socket.io/**', () => {})
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const request = route.request()
    const url = new URL(request.url())
    if (request.method() !== 'GET') requests.push({ path: url.pathname, body: request.postDataJSON() })
    const limits = { notes: 8, value: 2000, total: 6000 }
    if (url.pathname === '/api/studio/chat-notes/chats/chat-1') return route.fulfill({ json: { notes, limits } })
    if (url.pathname === '/api/studio/chat-notes/chats/chat-1/delete') { notes = notes.filter(note => note.label !== request.postDataJSON().label); return route.fulfill({ json: { notes, limits } }) }
    if (url.pathname === '/api/studio/chat-notes/chats/chat-1/set') {
      const { label, value } = request.postDataJSON()
      notes = [...notes.filter(note => note.label !== label), { label, value, updated_at: 3, by: 'person' }]
      return route.fulfill({ json: { notes, limits } })
    }
    if (url.pathname === '/api/studio/chat-board') {
      const id = url.searchParams.get('board')
      return route.fulfill({ json: { board: { id, name: boards.find(b => b.id === id)?.name }, stages: ['owner', 'waiting', 'doing', 'next', 'done'], lanes: id === 'b1' ? lanes : [], cards: id === 'b1' ? 3 : 0 } })
    }
    if (url.pathname === '/api/studio/chat-board/boards') return route.fulfill({ json: { boards } })
    if (url.pathname === '/api/studio/chat-board/chats') return route.fulfill({ json: { chats: [{ id: 'life', title: 'Auto-Life' }, { id: 'dnd', title: 'D&D kit' }, { id: 'japan', title: 'Japan map' }] } })
    if (url.pathname === '/api/studio/projects') return route.fulfill({ json: { projects: [] } })
    if (url.pathname === '/api/studio/chat-board/person/create') {
      const body = request.postDataJSON()
      const made = { id: 'b2', name: body.name, chats: body.chats.map((id: string) => ({ id, title: id })), cards: 0 }
      boards = [...boards, made]
      return route.fulfill({ json: { board: made } })
    }
    if (url.pathname === '/api/studio/chat-board/person/update') return route.fulfill({ json: { card: {} } })
    if (url.pathname === '/api/studio/chat-board/person/edit') return route.fulfill({ json: { board: boards[0] } })
    return route.fulfill({ json: {} })
  })
  const entry = '/@fs/' + resolve('tests/e2e/fixtures/chat-notes-board.ts').replaceAll('\\', '/').replace(/^\//, '')
  await page.route('**/__chat_notes_board__*', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="app"></div><script type="module" src="${entry}"></script></body></html>` }))
  await page.goto(`/__chat_notes_board__?show=${show}`)
  return { requests, errors }
}

test('chat notes: the box shows the notes, and saving sends only what changed', async ({ page }) => {
  const { requests, errors } = await openFixture(page, 'notes')
  const modal = page.getByTestId('chat-notes-modal')
  await expect(modal).toContainText('Chat notes')
  await expect(page.getByTestId('chat-note')).toHaveCount(2)
  await expect(modal).toContainText('Last changed by the agent')
  await page.getByTestId('chat-note-value').nth(0).locator('textarea').fill('Short answers.\nBritish English.')
  await page.getByTestId('chat-note-add').click()
  await page.getByTestId('chat-note-label').nth(2).locator('input').fill('todo')
  await page.getByTestId('chat-note-value').nth(2).locator('textarea').fill('Push the commits')
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/chat-notes.png` })
  await page.getByTestId('chat-notes-save').click()
  await expect.poll(() => requests.map(r => `${r.path.split('/').pop()} ${r.body.label}`)).toEqual(['set rules', 'set todo'])
  expect(errors).toEqual([])
})

test('boards: your boards with their chats, columns by stage, filter to one chat, move a card, open a chat, make a board', async ({ page }) => {
  const { requests, errors } = await openFixture(page, 'board')
  await expect(page.getByTestId('board-item')).toHaveCount(2)
  // All chats comes first: it can't be deleted or renamed, only its chats change.
  await expect(page.getByTestId('boards-view')).toContainText('Every chat that is on none of your boards')
  await expect(page.getByRole('button', { name: 'Delete board' })).toHaveCount(0)
  await page.getByTestId('board-edit').click()
  await expect(page.getByTestId('board-form-name').locator('input')).toBeDisabled()
  await page.getByTestId('board-form-save').click()
  await expect.poll(() => requests.find(r => r.path.endsWith('/edit'))?.body).toEqual({ board: 'all-1', chats: ['japan'] })
  await page.getByTestId('board-item').filter({ hasText: 'Games' }).click()
  await expect(page.getByTestId('board-card')).toHaveCount(3)
  await expect(page.getByTestId('board-column-owner')).toContainText('Push the two commits to GitHub')
  await expect(page.getByTestId('board-column-waiting')).toContainText('Waiting on Auto-Life')
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/boards-page.png` })
  await page.getByTestId('board-lane').filter({ hasText: 'D&D kit' }).click()
  await expect(page.getByTestId('board-card')).toHaveCount(2)
  await page.getByTestId('board-new').click()
  await page.getByTestId('board-form-name').locator('input').fill('Japan')
  await page.getByTestId('board-form-chats').click()
  await page.getByText('Japan map', { exact: true }).click()
  await page.keyboard.press('Escape')
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/boards-new.png` })
  await page.getByTestId('board-form-save').click()
  await expect.poll(() => requests.map(r => r.path)).toContain('/api/studio/chat-board/person/create')
  expect(requests.find(r => r.path.endsWith('/create'))?.body).toEqual({ name: 'Japan', chats: ['japan'] })
  await expect(page.getByTestId('board-item')).toHaveCount(3)
  await expect(page.getByText('No cards yet')).toBeVisible()
  await page.getByTestId('board-item').filter({ hasText: 'Games' }).click()
  await page.getByTestId('board-column-waiting').getByRole('button', { name: /Waiting on Auto-Life/ }).click()
  await expect.poll(() => page.evaluate(() => (window as any).__route())).toBe('/hermes/session/life')
  expect(errors).toEqual([])
})
