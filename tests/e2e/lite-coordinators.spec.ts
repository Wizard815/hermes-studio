import { test, expect } from '@playwright/test'
import { resolve } from 'node:path'

/** Lite coordinators in the Projects view: pick Lite for a project, open the overall Lite chat, switch the extras off. API mocked. */
test('Lite coordinators: mode picker, the All projects chat and the coordination switches', async ({ page }) => {
  const errors: string[] = []
  const writes: Array<{ method: string; path: string; body: any }> = []
  const settings = { overall: true, boards: true, overallSessionId: '' }
  const project = { id: 'p1', name: 'Homelab', folder: '/srv/homelab', instructions: '', profile: 'default', categoryId: 4, coordinatorSessionId: 'coord-1', defaultAgent: 'claude-code', worktrees: true, wakeCoordinator: true, coordinatorMode: 'full', threads: [], tasks: [], counts: { needsYou: 0, working: 0, done: 0, resolved: 0 }, createdAt: 1, updatedAt: 1 }
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => { localStorage.setItem('hermes_locale', 'en'); localStorage.setItem('studio_projects_expanded', '["p1"]') })
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    const body = request.method() === 'GET' ? null : request.postDataJSON()
    if (body !== null) writes.push({ method: request.method(), path, body })
    if (path === '/api/studio/coordination' && request.method() === 'PUT') { Object.assign(settings, body); return route.fulfill({ json: { settings } }) }
    if (path === '/api/studio/coordination') return route.fulfill({ json: { settings } })
    if (path === '/api/studio/projects/overall') { settings.overallSessionId = 'overall-1'; return route.fulfill({ json: { sessionId: 'overall-1' } }) }
    if (path === '/api/studio/projects/p1' && request.method() === 'PUT') { Object.assign(project, body); return route.fulfill({ json: { project } }) }
    if (path === '/api/studio/projects') return route.fulfill({ json: { projects: [project] } })
    return route.fulfill({ json: {} })
  })
  const entry = '/@fs/' + resolve('tests/e2e/fixtures/projects-list.ts').replaceAll('\\', '/').replace(/^\//, '')
  await page.route('**/__projects_list__*', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="app"></div><script type="module" src="${entry}"></script></body></html>` }))
  await page.goto('/__projects_list__')

  // The project's coordinator turns Lite in Edit project and says so in the list.
  await page.getByRole('button', { name: 'Edit' }).first().click()
  await page.getByTestId('project-form-mode').click()
  await page.getByText('Lite', { exact: true }).last().click()
  await page.getByTestId('project-form-save').click()
  await expect.poll(() => writes.find(item => item.path === '/api/studio/projects/p1')?.body).toMatchObject({ coordinatorMode: 'lite' })
  await expect(page.getByTestId('project-mode-p1')).toHaveText('Lite')

  // The overall Lite coordinator opens its chat.
  await page.getByTestId('projects-overall').click()
  await expect.poll(() => page.evaluate(() => (window as any).projectsFixture.opened())).toEqual(['overall-1'])

  // Both extras can be switched off; the All projects entry goes away.
  await page.getByTestId('projects-coordination').click()
  await page.getByTestId('coordination-boards').click()
  await expect.poll(() => writes.filter(item => item.path === '/api/studio/coordination').map(item => item.body)).toEqual([{ boards: false }])
  await page.getByTestId('coordination-overall').click()
  await expect.poll(() => writes.filter(item => item.path === '/api/studio/coordination').map(item => item.body)).toEqual([{ boards: false }, { overall: false }])
  await expect(page.getByTestId('projects-overall')).toHaveCount(0)
  expect(errors).toEqual([])
})
