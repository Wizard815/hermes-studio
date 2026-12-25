import { test, expect } from '@playwright/test'
import { resolve } from 'node:path'

/** New project: repos of the signed-in accounts or a pasted link, a folder browser, Lite's model list. API mocked. */
test('Projects: the New project form lists repos, browses folders and picks Lite from connected models', async ({ page }) => {
  const errors: string[] = []
  const posts: Array<{ path: string; body: any }> = []
  const projects: any[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => { localStorage.setItem('hermes_locale', 'en') })
  const counts = (threads: any[]) => ({
    needsYou: threads.filter(t => !t.resolved && t.liveStatus === 'blocked').length,
    working: threads.filter(t => !t.resolved && (t.liveStatus === 'working' || t.liveStatus === 'starting')).length,
    done: threads.filter(t => !t.resolved && t.liveStatus === 'done').length,
    resolved: threads.filter(t => t.resolved).length,
  })
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (request.method() !== 'GET') posts.push({ path, body: request.postDataJSON() })
    if (path === '/api/studio/projects' && request.method() === 'POST') {
      const body = request.postDataJSON()
      const project = { id: 'p1', name: body.name, folder: body.folder, instructions: body.instructions, profile: 'default', categoryId: 4, coordinatorSessionId: 'coord-1', defaultAgent: body.defaultAgent, threads: [] as any[], counts: counts([]), createdAt: 1, updatedAt: 1 }
      projects.push(project)
      return route.fulfill({ status: 201, json: { project } })
    }
    if (path === '/api/studio/projects') return route.fulfill({ json: { projects: projects.map(p => ({ ...p, counts: counts(p.threads) })) } })
    if (path === '/api/studio/projects/p1/threads') {
      const body = request.postDataJSON()
      const thread = { id: 't1', title: body.title || 'Fix the login test', agent: body.agent, brief: body.brief, paneId: 'w2:p1', sessionId: '', status: 'starting', liveStatus: 'starting', resolved: false, createdAt: 2, updatedAt: 2 }
      projects[0].threads.push(thread)
      return route.fulfill({ status: 201, json: { thread } })
    }
    if (path === '/api/studio/projects/p1/threads/t1/resolved') {
      projects[0].threads[0].resolved = request.postDataJSON().resolved
      return route.fulfill({ json: { thread: projects[0].threads[0] } })
    }
    if (path === '/api/studio/repo-pack/repos') return route.fulfill({ json: { connected: true, repos: [{ fullName: 'me/atlas', private: true, description: '', pushedAt: '', defaultBranch: 'main' }], forge: { configured: true, connected: true, url: 'http://forge.test:3000', repos: [{ fullName: 'fam/kiosk', private: true, url: 'http://forge.test:3000/fam/kiosk', cloneUrl: 'http://forge.test:3000/fam/kiosk.git' }] } } })
    if (path === '/api/studio/workspace/folders') return route.fulfill({ json: { base: '/home/me', current: '/home/me', folders: [{ name: 'code', path: 'code', fullPath: '/home/me/code' }] } })
    if (path === '/api/hermes/available-models') return route.fulfill({ json: { default: '', default_provider: '', allProviders: [], groups: [{ provider: 'custom:argos', label: 'Argos', base_url: '', api_key: '', models: ['qwen-small', 'gemma-big'] }] } })
    return route.fulfill({ json: {} })
  })
  const entry = '/@fs/' + resolve('tests/e2e/fixtures/projects-list.ts').replaceAll('\\', '/').replace(/^\//, '')
  await page.route('**/__projects_list__*', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="app"></div><script type="module" src="${entry}"></script></body></html>` }))
  await page.goto('/__projects_list__')

  await page.getByTestId('projects-new').click()
  await expect(page.getByTestId('project-form-lite-model')).toContainText('Decision logic (no chat model)')

  // A repo from a signed-in account names the project; its link stays editable.
  await page.getByTestId('project-form-repo-pick').click()
  await expect(page.getByText('me/atlas')).toBeVisible()
  await page.getByText('fam/kiosk').click()
  await expect(page.getByTestId('project-form-repo').locator('input')).toHaveValue('http://forge.test:3000/fam/kiosk.git')
  await expect(page.getByTestId('project-form-name').locator('input')).toHaveValue('kiosk')

  await page.getByTestId('project-form-browse').click()
  await page.getByText('code', { exact: true }).click()
  await expect(page.getByTestId('project-form-folder').locator('input')).toHaveValue('/home/me/code')
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: true })

  await page.getByTestId('project-form-lite-model').click()
  await page.getByText('qwen-small').click()
  await page.getByTestId('project-form-save').click()
  await expect.poll(() => posts.find(p => p.path === '/api/studio/projects')?.body).toMatchObject({ name: 'kiosk', folder: '/home/me/code', repo: 'http://forge.test:3000/fam/kiosk.git', liteModel: 'qwen-small', liteProvider: 'custom:argos' })
  expect(errors).toEqual([])
})
