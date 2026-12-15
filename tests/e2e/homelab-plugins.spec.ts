import { test, expect, type Page } from '@playwright/test'
import { resolve } from 'node:path'

/** The built-in homelab plugins' pages, mounted from plugins/builtin/<id>/client.mjs with their rpc calls mocked. */
async function openPlugin(page: Page, plugin: string, answer: (method: string, input: any) => unknown) {
  const calls: Array<{ method: string; input: any }> = []
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/__rpc/*', route => {
    const method = new URL(route.request().url()).pathname.split('/').pop()!
    const input = route.request().postDataJSON()
    calls.push({ method, input })
    try { return route.fulfill({ json: answer(method, input) ?? {} }) }
    catch (error: any) { return route.fulfill({ status: 403, json: { error: error.message } }) }
  })
  const repo = resolve('.').replaceAll('\\', '/').replace(/^\//, '')
  const entry = `/@fs/${repo}/tests/e2e/fixtures/homelab-plugin-page.ts`
  await page.route('**/__plugin_page__*', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="app"></div><script type="module" src="${entry}"></script></body></html>` }))
  await page.goto(`/__plugin_page__?plugin=${plugin}&root=${encodeURIComponent(repo)}`)
  return { calls, errors }
}

const RECOMMENDED = [{ name: 'markitdown', title: 'MarkItDown', url: 'https://github.com/microsoft/markitdown', description: 'Converts files to Markdown.', licence: 'MIT', config: { command: 'uvx', args: ['markitdown-mcp==0.0.1a8'] }, needs: 'uv on the Hermes host.' }]
const ENTRIES = [
  { name: 'tevonsb/homeassistant-mcp', url: 'https://github.com/tevonsb/homeassistant-mcp', category: 'Home Automation', description: 'Control Home Assistant devices.', official: false, languages: ['TypeScript'], scopes: ['local'], os: [] },
  { name: '77777R7/Octocrawl', url: 'https://github.com/77777R7/Octocrawl', category: 'Browser Automation', description: 'Web scraping into Markdown.', official: true, languages: ['TypeScript'], scopes: ['cloud', 'local'], os: [], install: 'npx -y @octocrawl/mcp', config: { command: 'npx', args: ['-y', '@octocrawl/mcp'] } },
]

function directory(method: string, input: any) {
  if (method === 'servers') return { names: [] }
  if (method === 'add') return { ok: true, name: input.name }
  const q = String(input?.q || '').toLowerCase()
  const entries = ENTRIES.filter(entry => !q || entry.description.toLowerCase().includes(q))
  return { source: { repo: 'https://github.com/punkpeye/awesome-mcp-servers', licence: 'MIT' }, fetchedAt: '2026-11-27T00:00:00Z', recommended: RECOMMENDED, categories: [{ name: 'Home Automation', count: 1 }, { name: 'Browser Automation', count: 1 }], total: entries.length, entries }
}

test('MCP Directory plugin: adds a recommended server after showing what it runs', async ({ page }) => {
  const { calls, errors } = await openPlugin(page, 'mcp-directory', directory)
  const card = page.getByTestId('mcp-recommended-markitdown')
  await expect(card).toContainText('uvx markitdown-mcp==0.0.1a8')
  await card.getByRole('button', { name: 'Add' }).click()
  await expect(page.getByRole('dialog')).toContainText('uvx markitdown-mcp==0.0.1a8')
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm' }).click()
  await expect.poll(() => calls.find(call => call.method === 'add')?.input).toEqual({ name: 'markitdown', config: { command: 'uvx', args: ['markitdown-mcp==0.0.1a8'] } })
  await expect(page.getByTestId('notices')).toContainText('Added markitdown')
  expect(errors).toEqual([])
})

test('MCP Directory plugin: searches the list and hands a server to Hermes', async ({ page }) => {
  const { calls, errors } = await openPlugin(page, 'mcp-directory', directory)
  await expect(page.getByTestId('mcp-directory-entry')).toHaveCount(2)
  await page.getByRole('searchbox', { name: 'Search servers' }).fill('scraping')
  await expect.poll(() => calls.some(call => call.method === 'search' && call.input?.q === 'scraping')).toBe(true)
  await expect(page.getByTestId('mcp-directory-entry')).toHaveCount(1)
  const crawl = page.getByTestId('mcp-directory-entry').first()
  await crawl.getByRole('button', { name: 'Set up with Hermes' }).click()
  await expect(page.getByTestId('route')).toContainText('/hermes/chat?compose=')
  expect(errors).toEqual([])
})

const GB = 1024 ** 3
function snapshot(sample: number) {
  return {
    timestamp: Date.now(),
    host: { hostname: 'tower', platform: 'linux', distro: 'Unraid', release: '7.1', arch: 'x64', uptimeSeconds: 3 * 86400 + 7200, cpuModel: 'Xeon' },
    cpu: { percent: 20 + sample, cores: [10, 55, 3, 90], loadAverage: [1, 0.5, 0.2] },
    memory: { totalBytes: 64 * GB, usedBytes: 24 * GB, availableBytes: 40 * GB, swapTotalBytes: 0, swapUsedBytes: 0 },
    disks: [{ mount: '/mnt/user', fs: '/dev/md1', type: 'xfs', sizeBytes: 8000 * GB, usedBytes: 5000 * GB, percent: 62.5 }],
    network: [{ iface: 'br0', rxBytesPerSec: 2048, txBytesPerSec: 512 }],
    processes: { total: 2, running: 1, list: [
      { pid: 812, parentPid: 1, name: 'plex', user: 'nobody', state: 'R', cpuPercent: 33.2, memPercent: 4, memRssBytes: 2 * GB, command: '/usr/lib/plexmediaserver' },
      { pid: 77, parentPid: 1, name: 'node', user: 'root', state: 'S', cpuPercent: 2.5, memPercent: 1, memRssBytes: 300 * 1024 ** 2, command: 'node studio' },
    ] },
    serverPid: 77,
  }
}

test('System plugin: shows the host, ends a process after asking, and stops a container', async ({ page }) => {
  let sample = 0, state = 'running'
  const { calls, errors } = await openPlugin(page, 'system-monitor', method => {
    if (method === 'snapshot') return snapshot(sample++)
    if (method === 'docker') return { available: true, version: '27.3.1', containers: [{ id: 'aaaaaaaaaaaa', name: 'nginx-proxy', image: 'nginx:1.27', state, status: state === 'running' ? 'Up 2 days' : 'Exited (0)', ports: ['443→443/tcp'] }] }
    if (method === 'docker-action') { state = 'exited'; return { ok: true } }
    return { ok: true }
  })
  await expect(page.getByTestId('system-view')).toContainText('tower')
  const rows = page.getByTestId('system-process')
  await expect(rows).toHaveCount(2)
  await expect(rows.filter({ hasText: 'node studio' }).getByRole('button')).toHaveCount(0)
  await rows.filter({ hasText: 'plex' }).getByRole('button', { name: /^End plex/ }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm' }).click()
  await expect.poll(() => calls.find(call => call.method === 'signal')?.input).toEqual({ pid: 812, signal: 'SIGTERM' })
  const container = page.getByTestId('system-container')
  await expect(container).toContainText('nginx-proxy')
  await container.getByRole('button', { name: 'Stop nginx-proxy' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm' }).click()
  await expect.poll(() => calls.find(call => call.method === 'docker-action')?.input).toEqual({ id: 'aaaaaaaaaaaa', action: 'stop' })
  expect(errors).toEqual([])
})

test('System plugin: someone who is not a super admin sees why, not numbers', async ({ page }) => {
  const { errors } = await openPlugin(page, 'system-monitor', () => { throw new Error('Only a Studio super admin can use the System page.') })
  await expect(page.getByTestId('system-view')).toContainText('Only a Studio super admin')
  expect(errors).toEqual([])
})

test('House board plugin: shows Argos GPUs and models and each app, read-only', async ({ page }) => {
  const board = {
    at: Date.now(),
    argos: { on: true, error: '', serving: true, gpus: [{ machine: '', gpu: 0, name: 'left MI50', util: 42, memUsedMb: 20480, memTotalMb: 32768, tempC: 61, powerW: 120 }],
      models: [{ id: 'gemma-4-26b', state: 'ready', busy: 1, apps: ['faith'], kept: true }], queue: [], loading: [], recent: [{ who: 'faith', model: 'gemma-4-26b', calls: 3, refused: 0 }] },
    apps: [
      { id: 'titan', name: 'T.I.T.A.N', on: true, op: 'board', text: 'plex is down since 09:12' },
      { id: 'auto', name: 'A.U.T.O', on: false, error: 'Set STUDIO_AUTO_URL and STUDIO_AUTO_KEY (a run gateway key with the read scope).' },
    ],
  }
  const { calls, errors } = await openPlugin(page, 'house', () => board)
  await expect(page.getByTestId('house-argos')).toContainText('left MI50')
  await expect(page.getByTestId('house-argos')).toContainText('20.0 GB / 32.0 GB')
  await expect(page.getByTestId('house-argos')).toContainText('1 busy: faith')
  await expect(page.getByTestId('house-titan')).toContainText('plex is down since 09:12')
  await expect(page.getByTestId('house-auto')).toContainText('STUDIO_AUTO_URL')
  await page.getByTestId('house-refresh').click()
  await expect.poll(() => calls.filter(call => call.method === 'board').at(-1)?.input).toEqual({ refresh: true })
  expect(calls.every(call => call.method === 'board')).toBe(true)
  expect(errors).toEqual([])
})
