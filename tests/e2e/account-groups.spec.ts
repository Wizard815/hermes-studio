import { expect, test } from '@playwright/test'

/** Settings → Account Management: make a group, give it a permission, turn on a profile's sandbox. API mocked. */
test('an administrator makes a group with permissions and turns on a sandbox', async ({ page }) => {
  const users = [
    { id: 1, username: 'boss', role: 'super_admin', status: 'active', profiles: [], default_profile: null, last_login_at: null },
    { id: 2, username: 'sam', role: 'admin', status: 'active', profiles: ['sam'], default_profile: 'sam', last_login_at: null },
  ]
  const access = {
    permissions: [
      { key: 'chat.files', category: 'chat', default: true },
      { key: 'agents.jobs', category: 'agents', default: false },
      { key: 'agents.coding', category: 'agents', default: false, risk: true },
    ],
    defaults: ['chat.files'],
    groups: [] as any[],
    users: [{ id: 2, permissions: ['chat.files'], profiles: ['sam'] }],
    sandboxes: [{ name: 'sam', sandboxed: false }],
  }
  await page.addInitScript(() => {
    const token = `x.${btoa(JSON.stringify({ sub: 1, username: 'boss', role: 'super_admin' }))}.x`
    localStorage.setItem('hermes_api_key', token)
    localStorage.setItem('hermes_locale', 'en')
  })
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const path = new URL(route.request().url()).pathname
    const body = route.request().postDataJSON?.() ?? null
    if (path === '/api/auth/users') return route.fulfill({ json: { users, profiles: ['default', 'sam'] } })
    if (path === '/api/access/groups') {
      access.groups = [{ id: 1, ...body }]
      access.users[0]!.permissions = [...access.defaults, ...body.permissions]
      return route.fulfill({ json: access })
    }
    if (path === '/api/studio/sandbox/agents') {
      expect(body).toEqual({ profile: 'sam', enabled: true })
      access.sandboxes[0]!.sandboxed = true
      return route.fulfill({ json: { agents: [] } })
    }
    if (path === '/api/access') return route.fulfill({ json: access })
    if (path === '/api/hermes/profiles') return route.fulfill({ json: { profiles: [{ name: 'default', active: true }] } })
    return route.fulfill({ json: {} })
  })
  await page.goto('/#/hermes/settings?tab=users')
  const panel = page.locator('.user-management')

  // The mocked profile has no model, which Studio asks about once.
  await page.getByRole('button', { name: 'Not now' }).click()
  await panel.getByRole('button', { name: 'Turn on sandbox' }).click()
  await expect(panel.getByRole('button', { name: 'Turn on sandbox' })).toHaveCount(0)

  await panel.locator('.n-tabs-tab', { hasText: 'Groups' }).click()
  await panel.getByRole('button', { name: 'New group' }).click()
  const dialog = page.locator('.group-modal')
  await dialog.getByLabel('Name').fill('Builders')
  await dialog.locator('.n-base-selection').first().click()
  await page.locator('.n-base-select-option', { hasText: 'sam' }).click()
  await expect(page.locator('.n-base-select-option', { hasText: 'boss' })).toHaveCount(0)
  await dialog.locator('.n-tabs-tab', { hasText: 'Permissions' }).click()
  await expect(dialog.getByRole('switch', { name: 'Add files' })).toHaveAttribute('aria-checked', 'true')
  await expect(dialog.getByText('Runs commands on the server, not in a sandbox.')).toBeVisible()
  await dialog.getByRole('switch', { name: 'Scheduled jobs' }).click()
  await dialog.getByRole('button', { name: 'Save' }).click()

  await expect(panel.locator('.group')).toContainText('Builders')
  expect(access.groups[0]).toMatchObject({ name: 'Builders', members: [2], permissions: ['agents.jobs'] })
  await panel.locator('.n-tabs-tab', { hasText: 'People' }).click()
  await panel.getByRole('button', { name: 'Can do' }).click()
  await expect(page.locator('.access-preview')).toContainText('Scheduled jobs')
  await expect(page.locator('.access-preview')).not.toContainText('Coding agents')
})
