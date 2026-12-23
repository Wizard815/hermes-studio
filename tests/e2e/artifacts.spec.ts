import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { paperDocument } from '../../packages/shared/artifact-paper'
import { BUILT_IN_TYPES, builtInType } from '../../packages/shared/artifacts'
import { checkArtifact } from '../../packages/server/src/modules/studio/services/studio-artifacts/checks'

const TOKEN = `x.${Buffer.from(JSON.stringify({ role: 'super_admin' })).toString('base64url')}.y`

const DASHBOARD = builtInType('dashboard')!
const WIDGET = builtInType('widget')!
const artifact = async (id: string, type: string, title: string, content: string, extra: Record<string, unknown> = {}) => ({
  id, type, title, content, data: '', feed: '', chat: 'chat-1', by: 'agent', preview: null,
  checks: (await checkArtifact(content, builtInType(type)!)).results, share: null,
  versions: [{ content, data: '', at: 1, by: 'agent', note: '' }], createdAt: 1, updatedAt: 2, ...extra,
})

async function open(page: Page, fixture = 'artifacts') {
  const requests: Array<{ method: string; path: string; body: any }> = []
  const errors: string[] = []
  let artifacts = [
    await artifact('a_dash000001', 'dashboard', 'House GPUs', DASHBOARD.starter),
    await artifact('a_widg000001', 'widget', 'Water', WIDGET.starter, { updatedAt: 1 }),
    await artifact('a_docu000001', 'document', 'Backup plan', builtInType('document')!.starter, { updatedAt: 0 }),
    await artifact('a_diag000001', 'diagram', 'House map', builtInType('diagram')!.starter, { updatedAt: 0 }),
    await artifact('a_slid000001', 'slides', 'Backups', builtInType('slides')!.starter, { updatedAt: 0 }),
  ]
  page.on('pageerror', error => errors.push(error.message))
  // The init script also runs in the sealed frame, where localStorage throws (as it should).
  await page.addInitScript(token => { if (window !== window.top) return; localStorage.setItem('hermes_locale', 'en'); localStorage.setItem('hermes_api_key', token); (window as any).__APP_VERSION__ = 'test' }, TOKEN)
  await page.routeWebSocket('**/socket.io/**', () => {})
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request()
    const url = new URL(request.url())
    const body = request.method() === 'GET' ? null : request.postDataJSON()
    if (request.method() !== 'GET') requests.push({ method: request.method(), path: url.pathname, body })
    if (url.pathname === '/api/studio/artifacts') return route.fulfill({ json: { artifacts, types: BUILT_IN_TYPES, feeds: [], canEditTypes: true, sharing: true } })
    const preview = /^\/api\/studio\/artifacts\/(a_\w+)\/preview$/.exec(url.pathname)
    if (preview) {
      const found = artifacts.find(a => a.id === preview[1])!
      const type = builtInType(found.type)!
      const outcome = await checkArtifact(found.content, type)
      return route.fulfill({ json: { stack: type.stack, compiled: outcome.compiled, passed: outcome.passed, checks: outcome.results, data: JSON.parse(type.sample), dataError: '' } })
    }
    if (/\/seen$/.test(url.pathname)) return route.fulfill({ json: { artifact: { ...artifacts[0], preview: { ok: body.ok, error: body.error, at: 3 } } } })
    if (/\/phone$/.test(url.pathname)) return route.fulfill({ json: { widget: { id: 'w_1', title: 'Water' } } })
    const share = /^\/api\/studio\/artifacts\/(a_\w+)\/share$/.exec(url.pathname)
    if (share) {
      const found = artifacts.find(a => a.id === share[1])!
      const next = { ...found, share: request.method() === 'DELETE' ? null : { path: `/shared/artifacts/${'k'.repeat(43)}`, createdAt: 1, expiresAt: Date.now() + body.days * 86_400_000, versionAt: found.versions.at(-1)!.at } }
      artifacts = artifacts.map(a => a.id === next.id ? next as any : a)
      return route.fulfill({ json: { artifact: next } })
    }
    const one = /^\/api\/studio\/artifacts\/(a_\w+)$/.exec(url.pathname)
    if (one && request.method() === 'GET') return route.fulfill({ json: { artifact: artifacts.find(a => a.id === one[1]), sharing: true, shareBase: 'https://studio.example' } })
    if (one && request.method() === 'PUT') {
      const found = artifacts.find(a => a.id === one[1])!
      if (body.content?.includes('from "fs"')) return route.fulfill({ status: 422, json: { error: 'Not saved: it fails a check it must pass. imports: only "react" can be imported.' } })
      const next = { ...found, ...body, updatedAt: found.updatedAt + 10, versions: [...found.versions, { content: body.content ?? found.content, data: '', at: 5, by: 'person', note: body.note || '' }] }
      next.checks = (await checkArtifact(next.content, builtInType(next.type)!)).results
      artifacts = artifacts.map(a => a.id === next.id ? next : a)
      return route.fulfill({ json: { artifact: next } })
    }
    const type = /^\/api\/studio\/artifacts\/types\/([\w-]+)$/.exec(url.pathname)
    if (type) return route.fulfill({ json: { type: { ...builtInType(type[1])!, ...body.type, edited: true } } })
    return route.fulfill({ json: {} })
  })
  const entry = '/@fs/' + resolve(`tests/e2e/fixtures/${fixture}.ts`).replaceAll('\\', '/').replace(/^\//, '')
  await page.route('**/__artifacts__*', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="app"></div><script type="module" src="${entry}"></script></body></html>` }))
  await page.goto('/__artifacts__')
  return { requests, errors }
}

test('artifacts: a chat-made dashboard draws in a sealed frame and the outcome goes back to Studio', async ({ page }) => {
  const { requests, errors } = await open(page)
  await expect(page.getByTestId('artifact-item')).toHaveCount(5)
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

test('artifacts: types list every built-in type, and a super admin edits one', async ({ page }) => {
  const { requests } = await open(page)
  await page.getByTestId('artifacts-tab-types').click()
  await expect(page.getByTestId('artifact-type-item')).toHaveText([/Widget/, /Dashboard/, /Website design/, /React app.*default/, /Document/, /Diagram/, /Slides/])
  await page.getByTestId('artifact-type-item').nth(1).click()
  await page.getByTestId('artifact-type-rules').locator('textarea').fill('Tables only.')
  await page.getByTestId('artifact-type-check-uses-data').click()
  await page.getByTestId('artifact-type-save').click()
  await expect.poll(() => requests.find(r => r.path === '/api/studio/artifacts/types/dashboard')?.body.type).toMatchObject({ rules: 'Tables only.', checks: ['alt-text', 'no-filler', 'local-files'] })
  await page.screenshot({ path: test.info().outputPath('artifacts-types.png'), fullPage: true })
})

test('artifacts in the chat: the card opens the artifact beside the chat, and Comment notes go to the chat as a message', async ({ page }) => {
  const { requests, errors } = await open(page, 'artifact-chat-pane')
  await page.getByTestId('artifact-card').click()
  const pane = page.getByTestId('artifact-pane')
  await expect(pane).toContainText('House GPUs')
  // The pane fills the side panel, also when no hint or notes stretch it.
  expect((await pane.boundingBox())!.width).toBeGreaterThan(550)
  const frame = page.frameLocator('[data-testid="artifact-iframe"]')
  await expect(frame.getByRole('heading', { name: 'House at a glance' })).toBeVisible()
  await expect.poll(() => requests.find(r => r.path.endsWith('/seen'))?.body).toEqual({ ok: true, error: '' })
  await page.getByTestId('artifact-comment-mode').click()
  await frame.getByRole('heading', { name: 'House at a glance' }).click()
  await expect(page.getByTestId('artifact-pin-form')).toContainText('Note 1 on heading "House at a glance"')
  await page.getByTestId('artifact-pin-text').locator('textarea').fill('Make the title smaller')
  await page.getByTestId('artifact-pin-add').click()
  await frame.getByText('Models loaded').click()
  await page.getByTestId('artifact-pin-text').locator('textarea').fill('Use green here')
  await page.getByTestId('artifact-pin-text').locator('textarea').press('Enter')
  await expect(page.getByTestId('artifact-note')).toHaveCount(2)
  await expect(frame.locator('.studio-pin')).toHaveText(['1', '2'])
  await page.screenshot({ path: test.info().outputPath('artifacts-chat-pane.png') })
  await page.getByTestId('artifact-notes-send').click()
  const sent: string[] = await page.evaluate(() => (window as any).artifactPaneFixture.sent)
  expect(sent).toHaveLength(1)
  expect(sent[0]).toContain('Notes on the artifact "House GPUs" (id a_dash000001, version 1):')
  expect(sent[0]).toMatch(/1\. On heading "House at a glance" \(\d+% across, \d+ px down\): Make the title smaller/)
  expect(sent[0]).toMatch(/2\. On box "Models loaded" in "House at a glance" .*: Use green here/)
  await expect(page.getByTestId('artifact-note')).toHaveCount(0)
  await page.getByTestId('artifact-pane-code').click()
  // Code: edit it, keep the draft when the panel closes, see why a save failed, then save.
  const source = page.getByTestId('artifact-pane-source')
  const save = page.getByTestId('artifact-save-code')
  await expect(source).toContainText('import React', { timeout: 20_000 })
  await expect(save).toBeDisabled()
  const write = async (text: string) => { await source.locator('.view-lines').click(); await page.keyboard.press('ControlOrMeta+A'); await page.keyboard.insertText(text) }
  await write('import fs from "fs"\nexport default function App() { return <h1>Mine</h1> }')
  await page.getByTestId('artifact-pane-close').click()
  await page.getByTestId('artifact-card').click()
  await page.getByTestId('artifact-pane-code').click()
  await expect(source).toContainText('Mine')
  await expect(pane).toContainText('Unsaved edits')
  await save.click()
  await expect(page.getByTestId('artifact-code-error')).toContainText('Not saved')
  await write('import React from "react"\nexport default function App() { return <h1>Written by me</h1> }')
  await save.click()
  await expect(frame.getByRole('heading', { name: 'Written by me' })).toBeVisible()
  await expect(pane).toContainText('Version 2')
  expect(requests.filter(r => r.method === 'PUT').at(-1)?.body).toMatchObject({ note: 'Edited by hand' })
  await page.getByTestId('artifact-pane-close').click()
  await expect(pane).toHaveCount(0)
  expect(errors).toEqual([])
})

test('artifacts: a document, a diagram and slides open beside the chat, take comments and are edited as text', async ({ page }) => {
  const { requests, errors } = await open(page, 'artifact-chat-pane')
  await expect(page.getByTestId('artifact-card')).toBeVisible({ timeout: 20_000 })
  const show = (id: string) => page.evaluate(name => (window as any).artifactPaneFixture.open(name), id)
  const frame = page.frameLocator('[data-testid="artifact-iframe"]')
  const seen = () => requests.filter(r => r.path.endsWith('/seen')).map(r => ({ id: r.path.split('/').at(-2), ...r.body }))

  await show('a_docu000001')
  await expect(frame.getByRole('heading', { name: 'Moving the backups' })).toBeVisible()
  await expect(frame.locator('.studio-diagram svg')).toBeVisible({ timeout: 20_000 })
  await expect.poll(seen).toContainEqual({ id: 'a_docu000001', ok: true, error: '' })
  await page.getByTestId('artifact-comment-mode').click()
  await frame.getByText('Copy once by hand').click()
  await expect(page.getByTestId('artifact-pin-form')).toContainText('in "Steps"')
  await page.getByTestId('artifact-pin-text').locator('textarea').fill('Open five files')
  await page.getByTestId('artifact-pin-add').click()
  await page.screenshot({ path: test.info().outputPath('artifacts-document.png') })
  await page.getByTestId('artifact-comment-mode').click()
  await page.getByTestId('artifact-pane-code').click()
  const source = page.getByTestId('artifact-pane-source')
  await expect(source).toContainText('Moving the backups', { timeout: 20_000 })
  await source.locator('.view-lines').click()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.insertText('# My own plan')
  await page.getByTestId('artifact-save-code').click()
  await expect(frame.getByRole('heading', { name: 'My own plan' })).toBeVisible()

  await show('a_diag000001')
  await expect(frame.locator('.studio-diagram svg')).toBeVisible({ timeout: 20_000 })
  await expect.poll(seen).toContainEqual({ id: 'a_diag000001', ok: true, error: '' })
  await frame.getByRole('button', { name: 'Zoom in' }).click()
  await expect(frame.locator('#studio-at')).toHaveText('125%')
  await frame.getByRole('button', { name: 'Fit the width' }).click()
  await page.getByTestId('artifact-comment-mode').click()
  await frame.getByText('Wall tablet').click()
  await expect(page.getByTestId('artifact-pin-form')).toContainText('diagram piece "Wall tablet"')
  await page.screenshot({ path: test.info().outputPath('artifacts-diagram.png') })

  await show('a_slid000001')
  await expect(frame.getByRole('heading', { name: 'Backups, in three slides' })).toBeVisible()
  await expect.poll(seen).toContainEqual({ id: 'a_slid000001', ok: true, error: '' })
  await page.getByTestId('artifact-comment-mode').click()
  await frame.getByRole('button', { name: 'Next slide' }).click()
  await expect(frame.locator('#studio-at')).toHaveText('2 of 3')
  await frame.getByText('One copy, on one PC').click()
  await page.getByTestId('artifact-pin-text').locator('textarea').fill('Say which PC')
  await page.getByTestId('artifact-pin-add').click()
  await expect(frame.locator('.studio-pin')).toHaveCount(1)
  // A pin stays on its own slide; Studio's arrows work while commenting.
  await frame.getByRole('button', { name: 'Next slide' }).click()
  await expect(frame.locator('.studio-diagram svg')).toBeVisible()
  await expect(frame.locator('.studio-pin')).toHaveCount(0)
  await expect(frame.getByRole('button', { name: 'Next slide' })).toBeDisabled()
  await page.screenshot({ path: test.info().outputPath('artifacts-slides.png') })
  await page.getByTestId('artifact-notes-send').click()
  expect((await page.evaluate(() => (window as any).artifactPaneFixture.sent))[0]).toMatch(/1\. On .*"One copy, on one PC".* \(slide 2, \d+% across/)
  expect(errors).toEqual([])
})

test('artifacts: Share makes one link, points it at the newest version and stops it', async ({ page }) => {
  const { requests } = await open(page, 'artifact-chat-pane')
  await expect(page.getByTestId('artifact-card')).toBeVisible({ timeout: 20_000 })
  await page.evaluate(() => (window as any).artifactPaneFixture.open('a_widg000001'))
  await expect(page.getByTestId('artifact-widget')).toBeVisible()
  await expect(page.getByTestId('artifact-pane-share')).toHaveCount(0)
  await page.evaluate(() => (window as any).artifactPaneFixture.open('a_docu000001'))
  await page.getByTestId('artifact-pane-share').click()
  const share = page.getByTestId('artifact-share')
  await expect(share).toContainText('without signing in')
  await page.getByTestId('artifact-share-make').click()
  await expect(page.getByTestId('artifact-share-link').locator('input')).toHaveValue(`https://studio.example/shared/artifacts/${'k'.repeat(43)}`)
  await expect(share).toContainText('Shows version 1')
  expect(requests.at(-1)).toMatchObject({ method: 'POST', body: { days: 30 } })
  await page.screenshot({ path: test.info().outputPath('artifacts-share.png') })
  await page.getByTestId('artifact-pane-code').click()
  const source = page.getByTestId('artifact-pane-source')
  await expect(source).toContainText('Moving the backups', { timeout: 20_000 })
  await source.locator('.view-lines').click()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.insertText('# Newer')
  await page.getByTestId('artifact-save-code').click()
  await page.getByTestId('artifact-share-update').click()
  await expect(share).toContainText('Shows version 2')
  await page.getByTestId('artifact-share-stop').click()
  await expect(page.getByTestId('artifact-share-make')).toBeVisible()
  await expect(page.getByTestId('artifact-share-link')).toHaveCount(0)
})

test('artifacts: a diagram in a panel that has no size yet waits, then draws whole', async ({ page }) => {
  const mermaid = readFileSync(resolve('node_modules/mermaid/dist/mermaid.min.js'), 'utf8')
  const { compiled } = await checkArtifact(builtInType('diagram')!.starter, builtInType('diagram')!)
  // Served as a page of its own: Studio's page is not needed, only the frame in a hidden panel.
  await page.route('**/__panel__', route => route.fulfill({ contentType: 'text/html', body: '<div id="panel" style="display:none;width:600px;height:500px"><iframe sandbox="allow-scripts" src="/__diagram__" style="width:100%;height:100%"></iframe></div>' }))
  await page.route('**/__diagram__', route => route.fulfill({ contentType: 'text/html', body: paperDocument('diagram', compiled, mermaid, 'n') }))
  await page.goto('/__panel__')
  await page.waitForTimeout(1000)
  await page.evaluate(() => { document.getElementById('panel')!.style.display = 'block' })
  const drawing = page.frameLocator('iframe').locator('.studio-diagram svg')
  await expect(drawing).toBeVisible({ timeout: 10_000 })
  // Drawn while hidden, it is an empty 16 by 16 box.
  expect(Number((await drawing.getAttribute('viewBox'))!.split(' ')[2])).toBeGreaterThan(300)
})
  expect((await piece.boundingBox())!.width).toBeGreaterThan(20)
})
