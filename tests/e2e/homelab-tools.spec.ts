import { test, expect, type Page } from '@playwright/test'
import { resolve } from 'node:path'

/** A JWT-shaped token whose payload says super_admin (the client only reads the role). */
const SUPER_ADMIN_TOKEN = `x.${Buffer.from(JSON.stringify({ role: 'super_admin' })).toString('base64url')}.y`

async function openFixture(page: Page, view: 'repo-pack' | 'emoji') {
  const requests: Array<{ method: string; path: string; search: string; body: any }> = []
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(token => { localStorage.setItem('hermes_locale', 'en'); localStorage.setItem('hermes_api_key', token); (window as any).__APP_VERSION__ = 'test' }, SUPER_ADMIN_TOKEN)
  await page.routeWebSocket('**/socket.io/**', () => {})
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const request = route.request()
    const url = new URL(request.url())
    requests.push({ method: request.method(), path: url.pathname, search: url.search, body: request.method() === 'GET' ? null : request.postDataJSON() })
    if (url.pathname === '/api/studio/repo-pack/repos') return route.fulfill({ json: { connected: true, repos: [{ fullName: 'Wizard815/argos', private: true, description: '', pushedAt: '', defaultBranch: 'main' }] } })
    if (url.pathname === '/api/studio/repo-pack') return route.fulfill({ json: { name: 'Wizard815_argos.repomix.md', content: '# Directory Structure\n', bytes: 22, repo: 'Wizard815/argos' } })
    return route.fulfill({ json: {} })
  })
  const entry = '/@fs/' + resolve('tests/e2e/fixtures/homelab-tools.ts').replaceAll('\\', '/').replace(/^\//, '')
  await page.route('**/__homelab_tools__*', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="app"></div><script type="module" src="${entry}"></script></body></html>` }))
  await page.goto(`/__homelab_tools__?view=${view}`)
  return { requests, errors }
}

test('Add a repo packs one of your GitHub repos and attaches the Markdown file', async ({ page }) => {
  const { requests, errors } = await openFixture(page, 'repo-pack')
  await page.getByRole('button', { name: 'Add a repo' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Your GitHub repos')
  await dialog.getByRole('textbox', { name: 'Repo', exact: true }).fill('Wizard815/argos')
  await dialog.getByRole('textbox', { name: 'Only these files (optional)' }).fill('cmd/**')
  await dialog.getByRole('button', { name: 'Pack and attach' }).click()
  await expect.poll(() => requests.find(r => r.path === '/api/studio/repo-pack')?.body).toEqual({ repo: 'Wizard815/argos', include: 'cmd/**', compress: true })
  await expect(page.getByTestId('attached')).toHaveText('Wizard815_argos.repomix.md text/markdown 22')
  expect(errors).toEqual([])
})

test('an emoji reply says what it means and offers Explain and Continue', async ({ page }) => {
  const { errors } = await openFixture(page, 'emoji')
  const card = page.getByTestId('emoji-reply')
  await expect(card).toContainText('Done, but there is a problem to know about')
  await card.getByRole('button', { name: 'Explain' }).click()
  await card.getByRole('button', { name: 'Continue' }).click()
  await expect(page.getByTestId('attached')).toHaveText('sent explain\nsent continue')
  expect(errors).toEqual([])
})
