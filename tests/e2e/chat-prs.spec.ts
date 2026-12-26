import { test, expect } from '@playwright/test'
import { resolve } from 'node:path'

const TOKEN = `x.${Buffer.from(JSON.stringify({ role: 'super_admin' })).toString('base64url')}.y`
const status = (state: string, checks: string, title: string, mergeable = 'clean') => ({ state, checks, title, mergeable, updatedAt: '' })

test('chat pull requests: states across repos, add one and remove one', async ({ page }) => {
  let prs: any[] = [
    { url: 'https://github.com/Wizard815/argos/pull/12', source: 'created', added_at: 1, status: status('open', 'failing', 'Fix pool retry', 'dirty') },
    { url: 'https://github.com/Wizard815/overseer/pull/4', source: 'created', added_at: 2, status: status('merged', 'passing', 'Read the new field') },
  ]
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(token => { localStorage.setItem('hermes_locale', 'en'); localStorage.setItem('hermes_api_key', token); (window as any).__APP_VERSION__ = 'test' }, TOKEN)
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/studio/chat-prs/chats/chat-1/add') prs = [...prs, { url: route.request().postDataJSON().url, source: 'person', added_at: 3 }]
    if (path === '/api/studio/chat-prs/chats/chat-1/remove') prs = prs.filter(pr => pr.url !== route.request().postDataJSON().url)
    return route.fulfill({ json: path.startsWith('/api/studio/chat-prs/') ? { prs } : {} })
  })
  const entry = '/@fs/' + resolve('tests/e2e/fixtures/chat-prs.ts').replaceAll('\\', '/').replace(/^\//, '')
  await page.route('**/__chat_prs__*', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="app"></div><script type="module" src="${entry}"></script></body></html>` }))
  await page.goto('/__chat_prs__')

  const rows = page.getByTestId('chat-pr')
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(0)).toContainText('Wizard815/argos #12')
  await expect(rows.nth(0)).toContainText('Open · Checks fail · Conflicts')
  await expect(rows.nth(1)).toContainText('Merged')
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/chat-prs.png` })
  await page.getByTestId('chat-pr-link').locator('input').fill('https://github.com/Wizard815/ALLGlance/pull/6')
  await page.getByTestId('chat-pr-add').click()
  await expect(rows).toHaveCount(3)
  await rows.nth(0).getByTestId('chat-pr-remove').click()
  await expect(rows).toHaveCount(2)
  expect(errors).toEqual([])
})
