import { test, expect, type Page } from '@playwright/test'
import { resolve } from 'node:path'
import { BUILT_IN_TYPES, builtInType } from '../../packages/shared/artifacts'
import { checkArtifact } from '../../packages/server/src/modules/studio/services/studio-artifacts/checks'

const TOKEN = `x.${Buffer.from(JSON.stringify({ role: 'super_admin' })).toString('base64url')}.y`

const DASHBOARD = builtInType('dashboard')!
const WIDGET = builtInType('widget')!
const artifact = (id: string, type: string, title: string, content: string, extra: Record<string, unknown> = {}) => ({
  id, type, title, content, data: '', feed: '', chat: 'chat-1', by: 'agent', preview: null,
  checks: checkArtifact(content, builtInType(type)!).results,
  versions: [{ content, data: '', at: 1, by: 'agent', note: '' }], comments: [] as any[], createdAt: 1, updatedAt: 2, ...extra,
})

async function open(page: Page) {
  const requests: Array<{ method: string; path: string; body: any }> = []
  const errors: string[] = []
  let artifacts = [
    artifact('a_dash000001', 'dashboard', 'House GPUs', DASHBOARD.starter),
    artifact('a_widg000001', 'widget', 'Water', WIDGET.starter, { updatedAt: 1 }),
  ]
  page.on('pageerror', error => errors.push(error.message))
  // The init script also runs in the sealed frame, where localStorage throws (as it should).
  await page.addInitScript(token => { if (window !== window.top) return; localStorage.setItem('hermes_locale', 'en'); localStorage.setItem('hermes_api_key', token); (window as any).__APP_VERSION__ = 'test' }, TOKEN)
  await page.routeWebSocket('**/socket.io/**', () => {})
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const request = route.request()
    const url = new URL(request.url())
    const body = request.method() === 'GET' ? null : request.postDataJSON()
    if (request.method() !== 'GET') requests.push({ method: request.method(), path: url.pathname, body })
    if (url.pathname === '/api/studio/artifacts') return route.fulfill({ json: { artifacts, types: BUILT_IN_TYPES, feeds: [], canEditTypes: true } })
    const preview = /^\/api\/studio\/artifacts\/(a_\w+)\/preview$/.exec(url.pathname)
    if (preview) {
      const found = artifacts.find(a => a.id === preview[1])!
      const type = builtInType(found.type)!
      const outcome = checkArtifact(found.content, type)
      return route.fulfill({ json: { stack: type.stack, compiled: outcome.compiled, passed: outcome.passed, checks: outcome.results, data: JSON.parse(type.sample), dataError: '' } })
    }
    if (/\/seen$/.test(url.pathname)) return route.fulfill({ json: { artifact: { ...artifacts[0], preview: { ok: body.ok, error: body.error, at: 3 } } } })
    const notes = /^\/api\/studio\/artifacts\/(a_\w+)\/notes(\/send)?$/.exec(url.pathname)
    if (notes) {
      const found = artifacts.find(a => a.id === notes[1])!
      const next = notes[2]
        ? { ...found, comments: found.comments.map((c: any) => c.status === 'new' ? { ...c, status: 'sent' } : c) }
        : { ...found, comments: [...found.comments, { id: `c_${found.comments.length}aaaa`, x: body.x ?? 0, y: body.y ?? 0, target: body.target ?? '', text: body.text, version: 1, status: 'new', replies: [], spot: body.spot !== false, at: 4 }] }
      artifacts = artifacts.map(a => a.id === next.id ? next : a)
      return route.fulfill({ json: { artifact: next, note: next.comments.at(-1), sent: 1, chat: 'chat-1' } })
    }
    if (/\/phone$/.test(url.pathname)) return route.fulfill({ json: { widget: { id: 'w_1', title: 'Water' } } })
    const one = /^\/api\/studio\/artifacts\/(a_\w+)$/.exec(url.pathname)
    if (one && request.method() === 'GET') return route.fulfill({ json: { artifact: artifacts.find(a => a.id === one[1]) } })
    if (one && request.method() === 'PUT') {
      const found = artifacts.find(a => a.id === one[1])!
      const next = { ...found, ...body, updatedAt: found.updatedAt + 10, versions: [...found.versions, { content: body.content ?? found.content, data: '', at: 5, by: 'person', note: body.note || '' }] }
      next.checks = checkArtifact(next.content, builtInType(next.type)!).results
      artifacts = artifacts.map(a => a.id === next.id ? next : a)
      return route.fulfill({ json: { artifact: next } })
    }
    const type = /^\/api\/studio\/artifacts\/types\/([\w-]+)$/.exec(url.pathname)
    if (type) return route.fulfill({ json: { type: { ...builtInType(type[1])!, ...body.type, edited: true } } })
    return route.fulfill({ json: {} })
  })
  const entry = '/@fs/' + resolve('tests/e2e/fixtures/artifacts.ts').replaceAll('\\', '/').replace(/^\//, '')
  await page.route('**/__artifacts__*', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="app"></div><script type="module" src="${entry}"></script></body></html>` }))
  await page.goto('/__artifacts__')
  return { requests, errors }
}

test('artifacts: a chat-made dashboard draws in a sealed frame and the outcome goes back to Studio', async ({ page }) => {
  const { requests, errors } = await open(page)
  await expect(page.getByTestId('artifact-item')).toHaveCount(2)
  const frame = page.frameLocator('[data-testid="artifact-iframe"]')
  await expect(frame.getByRole('heading', { name: 'House at a glance' })).toBeVisible()
  await expect(frame.getByRole('status')).toHaveText('1 down: Immich')
  await expect(page.getByTestId('artifact-draw-status')).toHaveText('Drew without errors.')
  await expect.poll(() => requests.find(r => r.path.endsWith('/seen'))?.body).toEqual({ ok: true, error: '' })
  await expect(page.getByTestId('artifact-iframe')).toHaveAttribute('sandbox', 'allow-scripts')
  await expect(page.getByTestId('artifact-checks-summary')).toHaveText('All 9 checks passed')
  await page.getByTestId('artifact-checks-toggle').click()
  await expect(page.getByTestId('artifact-checks')).toContainText('Passed')
  await page.screenshot({ path: test.info().outputPath('artifacts-dashboard.png'), fullPage: true })
  expect(errors).toEqual([])
})

test('artifacts: editing the code by hand saves a new version, and a draw error is shown in words', async ({ page }) => {
  const { requests } = await open(page)
  await expect(page.getByTestId('artifact-draw-status')).toHaveText('Drew without errors.')
  await page.getByTestId('artifact-view-code').click()
  await page.getByTestId('artifact-code').locator('textarea').fill('export default function App({ data }) { return <p>{data.nothing.here}</p> }')
  await page.getByTestId('artifact-save-code').click()
  await expect.poll(() => requests.find(r => r.method === 'PUT')?.body.content).toContain('data.nothing.here')
  await page.getByTestId('artifact-view-preview').click()
  await expect(page.getByTestId('artifact-draw-status')).toContainText('It hit an error while drawing')
  await expect.poll(() => requests.filter(r => r.path.endsWith('/seen')).at(-1)?.body.ok).toBe(false)
  await page.getByTestId('artifact-view-versions').click()
  await expect(page.getByTestId('artifact-versions').locator('li')).toHaveCount(2)
})

test('artifacts: a widget is sketched like the phone draws it and goes to the phone', async ({ page }) => {
  const { requests } = await open(page)
  await page.getByTestId('artifact-item').nth(1).click()
  await expect(page.getByTestId('artifact-widget')).toContainText('4 of 8 cups')
  await page.getByTestId('artifact-to-phone').click()
  await expect.poll(() => requests.some(r => r.path === '/api/studio/artifacts/a_widg000001/phone')).toBe(true)
  await page.screenshot({ path: test.info().outputPath('artifacts-widget.png'), fullPage: true })
})

test('artifacts: types list widget, dashboard, website design and React app, and a super admin edits one', async ({ page }) => {
  const { requests } = await open(page)
  await page.getByTestId('artifacts-tab-types').click()
  await expect(page.getByTestId('artifact-type-item')).toHaveText([/Widget/, /Dashboard/, /Website design/, /React app.*default/])
  await page.getByTestId('artifact-type-item').nth(1).click()
  await page.getByTestId('artifact-type-rules').locator('textarea').fill('Tables only.')
  await page.getByTestId('artifact-type-check-uses-data').click()
  await page.getByTestId('artifact-type-save').click()
  await expect.poll(() => requests.find(r => r.path === '/api/studio/artifacts/types/dashboard')?.body.type).toMatchObject({ rules: 'Tables only.', checks: ['alt-text', 'no-filler', 'local-files'] })
  await page.screenshot({ path: test.info().outputPath('artifacts-types.png'), fullPage: true })
})

test('artifacts: Comment mode pins a spot in the sealed page, and the notes go to the chat that made it', async ({ page }) => {
  const { requests, errors } = await open(page)
  const frame = page.frameLocator('[data-testid="artifact-iframe"]')
  await expect(page.getByTestId('artifact-draw-status')).toHaveText('Drew without errors.')
  await page.getByTestId('artifact-comment-mode').click()
  await expect(page.getByTestId('artifact-comment-mode')).toHaveAttribute('aria-pressed', 'true')
  await frame.getByRole('heading', { name: 'House at a glance' }).click()
  await expect(page.getByTestId('artifact-pin-form')).toContainText('Note on: heading "House at a glance"')
  await page.getByTestId('artifact-pin-text').locator('textarea').fill('Make the title smaller')
  await page.getByTestId('artifact-pin-add').click()
  await expect.poll(() => requests.find(r => r.path.endsWith('/notes'))?.body).toMatchObject({ text: 'Make the title smaller', target: 'heading "House at a glance"' })
  await expect(page.getByTestId('artifact-note')).toHaveCount(1)
  await expect(page.getByTestId('artifact-note-status')).toHaveText('Not sent')
  await expect(frame.locator('.studio-pin')).toHaveText('1')
  await page.screenshot({ path: test.info().outputPath('artifacts-pins.png'), fullPage: true })
  await page.getByTestId('artifact-notes-send').click()
  await expect.poll(() => requests.some(r => r.path === '/api/studio/artifacts/a_dash000001/notes/send')).toBe(true)
  await expect(page.getByTestId('artifact-note-status')).toHaveText('Sent, waiting')
  await expect(page.getByTestId('artifact-notes-status')).toContainText('The chat is working on 1 note')
  expect(errors).toEqual([])
})

test('artifacts: a widget piece gets a pin, an ask goes to the chat, and Edit by hand moves the + Cup button', async ({ page }) => {
  const { requests } = await open(page)
  await page.getByTestId('artifact-item').nth(1).click()
  await page.getByTestId('artifact-comment-mode').click()
  await page.getByTestId('artifact-widget').getByText('+ Cup').click()
  await expect(page.getByTestId('artifact-pin-form')).toContainText('button "+ Cup" (piece 0.3.0)')
  await page.getByTestId('artifact-pin-cancel').click()
  await page.getByTestId('artifact-ask-text').locator('textarea').fill('Put the buttons at the top')
  await page.getByTestId('artifact-ask-send').click()
  await expect.poll(() => requests.filter(r => r.path.includes('/notes')).map(r => r.path.split('/').pop())).toEqual(['notes', 'send'])
  expect(requests.find(r => r.path.endsWith('/notes'))?.body).toEqual({ text: 'Put the buttons at the top', spot: false })
  await page.getByTestId('artifact-view-edit').click()
  await page.getByTestId('artifact-widget').getByText('+ Cup').click()
  await page.getByTestId('artifact-hand-edit').getByRole('button', { name: 'Move down' }).click()
  await page.screenshot({ path: test.info().outputPath('artifacts-hand-edit.png'), fullPage: true })
  await page.getByTestId('artifact-save-hand').click()
  await expect.poll(() => {
    const put = requests.find(r => r.method === 'PUT')
    return put ? JSON.parse(put.body.content).custom.layout.children[3].children.map((c: any) => c.text) : null
  }).toEqual(['Undo', '+ Cup'])
})
