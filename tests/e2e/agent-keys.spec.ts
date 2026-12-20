import { test, expect, type Page } from '@playwright/test'
import { resolve } from 'node:path'

const TOKEN = `x.${Buffer.from(JSON.stringify({ role: 'super_admin' })).toString('base64url')}.y`
const SECRET = 'eyJhbGciOiJIUzI1NiJ9.pasted-ha-token'

/** Settings → Keys (docs/agent-keys.md): an agent's request is filled here, and values never come back. */
async function openFixture(page: Page) {
  const requests: Array<{ method: string; path: string; body: any }> = []
  const errors: string[] = []
  let state: any = {
    keys: [{ id: 'k1', name: 'GH_TOKEN', note: 'GitHub', hosts: ['api.github.com'], inject: 'bearer', allow: 'always', created_at: 1, updated_at: 1, uses: 3, used_at: Date.now() }],
    requests: [{ id: 'r1', name: 'HA_TOKEN', why: 'edit the dashboards', where: 'HA → Profile → Security', from: 'chat:s-tablet', session_id: 's-tablet', created_at: Date.now() }],
    grants: [{ key_id: 'k1', session_id: 's-old', at: 1 }],
  }
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(token => { localStorage.setItem('hermes_locale', 'en'); localStorage.setItem('hermes_api_key', token); (window as any).__APP_VERSION__ = 'test' }, TOKEN)
  await page.routeWebSocket('**/socket.io/**', () => {})
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const request = route.request()
    const url = new URL(request.url())
    const body = request.method() === 'GET' || request.method() === 'DELETE' ? null : request.postDataJSON()
    if (request.method() !== 'GET') requests.push({ method: request.method(), path: url.pathname + url.search, body })
    if (url.pathname === '/api/studio/agent-keys/requests/r1/fill') {
      state = { ...state, requests: [], keys: [...state.keys, { id: 'k2', name: 'HA_TOKEN', note: 'edit the dashboards', hosts: body.hosts, inject: 'bearer', allow: body.allow, created_at: 2, updated_at: 2, uses: 0 }] }
      return route.fulfill({ json: state.keys[1] })
    }
    if (url.pathname === '/api/studio/agent-keys/k1/grants' && request.method() === 'DELETE') {
      state = { ...state, grants: [] }
      return route.fulfill({ json: { ok: true } })
    }
    if (url.pathname === '/api/studio/agent-keys') return route.fulfill({ json: state })
    return route.fulfill({ json: {} })
  })
  const entry = '/@fs/' + resolve('tests/e2e/fixtures/agent-keys.ts').replaceAll('\\', '/').replace(/^\//, '')
  await page.route('**/__agent_keys__*', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="en"><head></head><body><div id="app"></div><script type="module" src="${entry}"></script></body></html>` }))
  await page.goto('/__agent_keys__')
  return { requests, errors }
}

test('Keys: fill an agent\'s request with a hidden value, and take a chat\'s Yes back', async ({ page }) => {
  const { requests, errors } = await openFixture(page)
  const section = page.getByTestId('agent-keys-settings')
  await expect(section.getByRole('heading', { name: 'Keys for agents' })).toBeVisible()
  const request = section.getByTestId('agent-key-request-HA_TOKEN')
  await expect(request).toContainText('edit the dashboards')
  await expect(request).toContainText('asked by s-tablet')

  const field = request.getByTestId('agent-key-fill-HA_TOKEN').locator('input')
  await expect(field).toHaveAttribute('type', 'password')
  await field.fill(SECRET)
  await request.locator('textarea').fill('ha.local:8123')
  await request.getByTestId('agent-key-save-HA_TOKEN').click()
  await expect.poll(() => requests.at(-1)).toMatchObject({ method: 'POST', path: '/api/studio/agent-keys/requests/r1/fill', body: { value: SECRET, hosts: ['ha.local:8123'], allow: 'ask' } })
  await expect(section.getByTestId('agent-key-HA_TOKEN')).toBeVisible()
  await expect(section.getByTestId('agent-key-request-HA_TOKEN')).toHaveCount(0)
  await expect(page.locator('body')).not.toContainText(SECRET)

  const gh = section.getByTestId('agent-key-GH_TOKEN')
  await expect(gh).toContainText('Always, no question')
  await expect(gh).toContainText('s-old')
  await gh.getByRole('button', { name: 'Take back' }).click()
  await expect.poll(() => requests.at(-1)).toMatchObject({ method: 'DELETE', path: '/api/studio/agent-keys/k1/grants?sessionId=s-old' })
  await expect(gh).not.toContainText('s-old')
  expect(errors).toEqual([])
})
