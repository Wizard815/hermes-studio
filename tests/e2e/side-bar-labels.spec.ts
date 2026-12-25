import { expect, test, type Page } from '@playwright/test'
import { defaultNavigationSettings } from '../../packages/shared/navigation-settings'

const token = `fixture.${Buffer.from(JSON.stringify({ sub: '1', role: 'super_admin' })).toString('base64url')}.fixture`

async function mockStudio(page: Page) {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(token => {
    localStorage.setItem('hermes_locale', 'en')
    localStorage.setItem('hermes_active_profile_name', 'default')
    localStorage.setItem('hermes_api_key', token)
  }, token)
  await page.routeWebSocket('**/socket.io/**', () => {})
  await page.route(url => url.pathname.startsWith('/api/') || url.pathname === '/health', async route => {
    const path = new URL(route.request().url()).pathname
    let json: unknown = {}
    if (path === '/health') json = { status: 'ok' }
    else if (path === '/api/auth/me') json = { user: { id: 1, username: 'fixture', role: 'super_admin' } }
    else if (path === '/api/navigation') json = { items: defaultNavigationSettings().items }
    else if (path === '/api/studio/plugins') json = { revision: 1, plugins: [] }
    else if (path === '/api/studio/plugins/events') json = { generation: 'labels', cursor: 0, events: [] }
    else if (path === '/api/hermes/profiles') json = { profiles: [{ name: 'default', active: true }] }
    else if (path === '/api/hermes/available-models') {
      const groups = [{ provider: 'custom:argos', label: 'Argos', base_url: 'http://argos.test/v1', api_key: 'fixture', models: ['fixture-model'] }]
      json = { groups, allProviders: groups, profiles: [], default: 'fixture-model', default_provider: 'custom:argos' }
    }
    await route.fulfill({ json })
  })
  return errors
}

test('names every side bar icon and leads from the key settings to Add Provider', async ({ page }) => {
  const errors = await mockStudio(page)
  await page.goto('/#/hermes/settings?tab=models')

  const rail = page.locator('.studio-navigation-rail')
  await expect(rail.getByRole('link', { name: 'Models', exact: true })).toContainText('Models')
  await expect(rail.getByRole('link', { name: 'Settings', exact: true })).toContainText('Settings')
  for (const link of await rail.getByRole('link').all()) await expect(link.locator('.studio-navigation-rail__label')).not.toBeEmpty()

  await page.locator('.settings-view').getByRole('button', { name: 'Add Provider' }).click()
  await expect(page).toHaveURL(/#\/hermes\/models/)
  await expect(page.getByRole('dialog')).toContainText('Add Provider')
  expect(errors).toEqual([])
})
