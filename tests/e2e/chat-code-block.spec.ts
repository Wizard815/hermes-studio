import { test, expect } from '@playwright/test'
import { resolve } from 'node:path'

test('typing ``` opens a code block that takes a multi-line paste', async ({ page }) => {
  await page.routeWebSocket('**/socket.io/**', () => {})
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const path = new URL(route.request().url()).pathname
    return route.fulfill({ json: path === '/api/auth/me' ? { user: { id: 1, username: 'fixture', role: 'super_admin' } } : {} })
  })
  const entry = '/@fs/' + resolve('tests/e2e/fixtures/chat-pending-send.ts').replace(/^\//, '')
  await page.route('**/__code_block__', route => route.fulfill({ contentType: 'text/html', body: `<div id="app"></div><script type="module" src="${entry}"></script>` }))
  await page.goto('/__code_block__')
  const input = page.locator('textarea')
  await input.pressSequentially('fix this ```')
  await expect(input).toHaveValue('fix this \n```\n\n```')
  await page.keyboard.insertText('const a = 1\nconst b = 2')
  await page.keyboard.press('Enter')
  await page.keyboard.type('a + b')
  await expect(input).toHaveValue('fix this \n```\nconst a = 1\nconst b = 2\na + b\n```')
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT })
  await page.keyboard.press('Control+Enter')
  await expect(input).toHaveValue('')
})
