import { afterEach, expect, it, vi } from 'vitest'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PluginManager } from '../../packages/server/src/modules/studio/services/plugins/manager'
import { reconcileBuiltinPlugins } from '../../packages/server/src/modules/studio/services/plugins/builtin'
// @ts-expect-error plain JavaScript plugin module
import * as plugin from '../../plugins/builtin/studio-cli/server.mjs'

/** Ithaca as a Studio agent (plugins/builtin/studio-cli), against a stand-in program. */
const fake = resolve('tests/fixtures/studio-cli/fake-studio-cli.mjs')
const who = { userId: 1, profile: 'work' }
const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })

async function temp() {
  const dir = await mkdtemp(join(tmpdir(), 'studio-cli-plugin-'))
  cleanup.push(() => rm(dir, { recursive: true, force: true }))
  return dir
}
async function fakeLog(home: string) {
  return (await readFile(join(home, 'fake.log'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
}
/** A plugin context with one agent slot, and a run context that records what Studio would get. */
async function harness(options: { config?: Record<string, unknown>; env?: Record<string, string>; superAdmin?: boolean; binary?: string } = {}) {
  const root = await temp(), dataDir = join(root, 'data'), workspaceDir = join(root, 'work'), runtimeDir = join(root, 'runtime')
  await mkdir(workspaceDir)
  let definition: any
  const env = { PATH: process.env.PATH!, HOME: root, AUTH_TOKEN: 'studio-server-secret', STUDIO_RADIO_KEY: 'radio-secret', STUDIO_CLI_HOME: join(root, 'own-home'), ...options.env }
  await mkdir(env.STUDIO_CLI_HOME, { recursive: true })
  plugin.apply({ config: { binary: options.binary ?? fake, ...options.config }, paths: { dataDir }, extensions: { agents: { register(value: any) { definition = value; return { id: 'plugin:studio-cli/agent', dispose: async () => {} } } } } },
    { env, isSuperAdmin: async () => options.superAdmin === true })
  const events: any[] = [], approvals: any[] = []
  const run = (extra: Record<string, unknown> = {}) => ({
    identity: { userId: 2, profile: 'work', agentId: 'plugin:studio-cli/agent', sessionId: 's1', runId: 'r1' },
    mode: 'scoped', permissionMode: 'ask', signal: new AbortController().signal, deadlineAt: Date.now() + 60_000,
    model: { provider: 'custom:argos', model: 'house-main', apiMode: 'chat_completions', baseUrl: 'http://studio-proxy/v1/', token: 'run-token', contextWindow: 32000, outputLimit: 4096 },
    paths: { runtimeDir, workspaceDir }, mcpServers: {}, log: { info() {}, warn() {}, error() {} },
    output: { emit: async (event: any) => { events.push(event) } },
    interactions: { approve: async (input: any) => { approvals.push(input); return { outcome: 'approved' } } },
    attachments: { resolve: async () => { throw new Error('none') }, read: async () => { throw new Error('none') } },
    ...extra,
  })
  const input = (text: string, history: any[] = []) => ({ input: [{ type: 'text', text }], history, instructions: [{ kind: 'system', text: 'Studio instructions' }, { kind: 'task', text: 'Be brief.' }], options: {} })
  const scopedHome = join(dataDir, 'homes', '2', 'work')
  return { definition, events, approvals, run, input, env, root, workspaceDir, scopedHome }
}

it('ships as a built-in plugin that registers the Ithaca agent', async () => {
  const home = await temp()
  const manager = new PluginManager(home, { authorize() {}, api: async () => null, emit() {}, log() {} })
  cleanup.push(() => manager.close())
  await reconcileBuiltinPlugins(manager, who)
  expect(manager.snapshot().plugins.find(item => item.manifest.id === 'studio-cli')).toMatchObject({ enabled: true, source: 'builtin:studio-cli' })
  expect(manager.registeredAgents().map(agent => agent.id)).toContain('plugin:studio-cli/agent')
})

it('reports the program, and says what to do when it is missing', async () => {
  const f = await harness()
  expect(await f.definition.getStatus({ signal: undefined })).toMatchObject({ installed: true, version: '9.9.9' })
  const missing = await harness({ binary: join(tmpdir(), 'no-such-ithaca') })
  const status = await missing.definition.getStatus({ signal: undefined })
  expect(status).toMatchObject({ installed: false, version: '', source: 'not-installed' })
  expect(status.error).toContain('STUDIO_CLI_BIN')
  await expect(missing.definition.runtime.createSession({}).run(missing.input('hello'), missing.run())).rejects.toThrow(/wasn't found/)
})

it("runs a message on Studio's model: text, thinking, a paired tool call, an approval card, tokens and a saved chat", async () => {
  const f = await harness()
  const session = f.definition.runtime.createSession({})
  const result = await session.run(f.input('use a tool'), f.run())
  expect(result.content).toEqual([{ type: 'text', text: 'On it.\n\nDone: use a tool' }])
  expect(result.finishReason).toBe('stop')
  expect(result.usage).toEqual({ inputTokens: 120, outputTokens: 7, isEstimated: false })
  expect(result.checkpoint).toEqual({ schemaVersion: 1, data: { sessionId: 'chat-1', mode: 'scoped' } })
  expect(f.events.filter(event => event.type !== 'status').map(event => event.type)).toEqual(['reasoning.summary.delta', 'text.delta', 'tool.started', 'tool.completed', 'text.delta', 'text.delta'])
  expect(f.events.find(event => event.type === 'tool.started')).toMatchObject({ callId: 'call-1', name: 'bash', input: { command: 'rm -rf build' } })
  expect(f.approvals).toHaveLength(1)
  expect(f.approvals[0]).toMatchObject({ operationId: 'call-1', title: 'bash: rm -rf build', input: { command: 'rm -rf build' } })
  expect(f.approvals[0].details).toContain('this mode asks before commands')

  const log = await fakeLog(f.scopedHome), started = log[0].started
  // Studio's model for this message, its own home, the chat's folder, Studio's instructions.
  expect(started).toMatchObject({ model: 'house-main', base: 'http://studio-proxy/v1', key: 'run-token', instructions: 'Studio instructions\n\nBe brief.' })
  expect(await import('node:fs/promises').then(fs => fs.realpath(started.cwd))).toBe(await import('node:fs/promises').then(fs => fs.realpath(f.workspaceDir)))
  // None of the Studio server's own keys reach it.
  expect(started.env).not.toContain('AUTH_TOKEN'); expect(started.env).not.toContain('STUDIO_RADIO_KEY')
  expect(log.find(entry => entry.got === 'session/set_mode').params.modeId).toBe('ask')
  expect(log.some(entry => entry.got === 'session/set_model')).toBe(false)

  // The next message loads the chat Ithaca saved, and sends no old history again.
  const again = await session.run(f.input('second', [{ role: 'user', content: [{ type: 'text', text: 'use a tool' }] }]), f.run())
  expect(again.checkpoint.data.sessionId).toBe('chat-1')
  const later = (await fakeLog(f.scopedHome)).slice(log.length)
  expect(later.find(entry => entry.got === 'session/load').params.sessionId).toBe('chat-1')
  expect(later.find(entry => entry.got === 'session/prompt').params.prompt).toEqual([{ type: 'text', text: 'second' }])
})

it('picks the chat up from a checkpoint, and from the chat so far when the saved chat is gone', async () => {
  const f = await harness()
  const session = f.definition.runtime.createSession({ resumeState: { schemaVersion: 1, data: { sessionId: 'lost-chat', mode: 'scoped' } } })
  const result = await session.run(f.input('carry on', [
    { role: 'user', content: [{ type: 'text', text: 'the colour is teal' }] }, { role: 'assistant', content: [{ type: 'text', text: 'Noted.' }] },
  ]), f.run())
  expect(result.checkpoint.data.sessionId).toBe('chat-1')
  const log = await fakeLog(f.scopedHome)
  expect(log.some(entry => entry.got === 'session/load')).toBe(true)
  const prompt = log.find(entry => entry.got === 'session/prompt').params.prompt
  expect(prompt[0].text).toContain('User: the colour is teal'); expect(prompt[0].text).toContain('Assistant: Noted.')
  expect(prompt[1]).toEqual({ type: 'text', text: 'carry on' })
})

it('passes a No back to Ithaca and closes the tool call as failed', async () => {
  const f = await harness()
  const run = f.run({ interactions: { approve: async () => ({ outcome: 'denied' }) } })
  await f.definition.runtime.createSession({}).run(f.input('use a tool'), run)
  expect(f.events.find(event => event.type === 'tool.failed')).toMatchObject({ callId: 'call-1', error: 'The user said no.' })
  expect((await fakeLog(f.scopedHome)).find(entry => entry.answer).answer).toEqual({ outcome: { outcome: 'selected', optionId: 'no' } })
})

it("in Full Access, never lets Studio's automatic Yes answer what Ithaca still asks about", async () => {
  const f = await harness()
  await f.definition.runtime.createSession({}).run(f.input('use a tool'), f.run({ permissionMode: 'full_access' }))
  expect(f.approvals).toEqual([])
  const log = await fakeLog(f.scopedHome)
  expect(log.find(entry => entry.got === 'session/set_mode').params.modeId).toBe('full')
  expect(log.find(entry => entry.answer).answer).toEqual({ outcome: { outcome: 'selected', optionId: 'no' } })
  expect(f.events.some(event => event.type === 'status' && /held back bash/.test(event.message || ''))).toBe(true)
  expect(f.events.some(event => event.type === 'tool.failed')).toBe(true)
})

it('stops the program when the run is cancelled', async () => {
  const f = await harness()
  const controller = new AbortController()
  const running = f.definition.runtime.createSession({}).run(f.input('hang'), f.run({ signal: controller.signal }))
  await vi.waitFor(async () => expect((await fakeLog(f.scopedHome)).some(entry => entry.got === 'session/prompt')).toBe(true), { timeout: 5000 })
  controller.abort(new Error('stopped by the user'))
  await expect(running).rejects.toThrow(/stopped by the user/)
})

it("keeps Ithaca's own setup off, then for super admins only, with its own models", async () => {
  const off = await harness()
  expect(await off.definition.modes.global.listModels({ signal: undefined })).toMatchObject({ status: 'unsupported', models: [] })
  await expect(off.definition.runtime.createSession({}).run(off.input('hello'), off.run({ mode: 'global', model: {} }))).rejects.toThrow(/turned off/)

  const member = await harness({ config: { ownSetup: true } })
  await expect(member.definition.runtime.createSession({}).run(member.input('hello'), member.run({ mode: 'global', model: {} }))).rejects.toThrow(/super admin/)
  expect(existsSync(join(member.env.STUDIO_CLI_HOME, 'fake.log'))).toBe(false)

  const admin = await harness({ config: { ownSetup: true }, superAdmin: true })
  expect(await admin.definition.modes.global.listModels({ signal: undefined })).toEqual({ status: 'ready', source: 'ithaca', scope: 'available',
    models: [{ id: 'house-main', name: 'house-main', isDefault: true }, { id: 'house-small', name: 'house-small', isDefault: false }] })
  const result = await admin.definition.runtime.createSession({}).run(admin.input('hello'), admin.run({ mode: 'global', model: { model: 'house-small' } }))
  expect(result.checkpoint.data).toEqual({ sessionId: 'chat-1', mode: 'global' })
  const log = await fakeLog(admin.env.STUDIO_CLI_HOME)
  // Its own home and house keys, and the model picked from its own list.
  expect(log[0].started.env).toContain('STUDIO_RADIO_KEY')
  expect(log.find(entry => entry.got === 'session/set_model').params.modelId).toBe('house-small')
})

it('hands Studio\'s tools for the run to Ithaca in ACP shape', () => {
  expect(plugin.acpMcpServers({
    studio: { command: 'node', args: ['mcp.js'], env: { TOKEN_FILE: '/run/t' } },
    web: { url: 'http://studio/mcp', headers: { Authorization: 'Bearer x' } }, broken: {},
  })).toEqual([
    { name: 'studio', command: 'node', args: ['mcp.js'], env: [{ name: 'TOKEN_FILE', value: '/run/t' }] },
    { type: 'http', name: 'web', url: 'http://studio/mcp', headers: [{ name: 'Authorization', value: 'Bearer x' }] },
  ])
})

// The real program against a stand-in model: STUDIO_CLI_TEST_BIN=/path/to/ithaca.
it.skipIf(!process.env.STUDIO_CLI_TEST_BIN)('runs the real ithaca end to end', async () => {
  const seen: any[] = []
  const model = createServer((req, res) => {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      if (req.url?.endsWith('/models')) { res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify({ data: [{ id: 'house-main' }] })) }
      const request = JSON.parse(body); seen.push({ auth: req.headers.authorization, request })
      const calls = seen.length
      res.setHeader('Content-Type', 'text/event-stream')
      const chunk = (delta: unknown, finish: string | null = null) => res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)
      if (calls === 1) chunk({ tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: 'echo studio-$((40+2)) > made.txt && cat made.txt' }) } }] }, 'tool_calls')
      else chunk({ content: 'The file says studio-42.' }, 'stop')
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 50 * calls, completion_tokens: 6 } })}\n\ndata: [DONE]\n\n`); res.end()
    })
  })
  await new Promise<void>(done => model.listen(0, '127.0.0.1', done))
  cleanup.push(() => new Promise(done => model.close(() => done())))
  const f = await harness({ binary: process.env.STUDIO_CLI_TEST_BIN })
  const run = f.run({ model: { provider: 'custom:argos', model: 'house-main', apiMode: 'chat_completions', baseUrl: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`, token: 'run-token', contextWindow: 32000, outputLimit: 4096 } })
  const session = f.definition.runtime.createSession({})
  const result = await session.run(f.input('make the file'), run)
  expect(result.content).toEqual([{ type: 'text', text: 'The file says studio-42.' }])
  expect(result.usage).toMatchObject({ inputTokens: 150, outputTokens: 12 })
  expect(await readFile(join(f.workspaceDir, 'made.txt'), 'utf8')).toBe('studio-42\n')
  expect(f.approvals).toHaveLength(1)
  expect(f.events.find(event => event.type === 'tool.completed').result).toContain('studio-42')
  expect(seen[0].auth).toBe('Bearer run-token')
  expect(JSON.stringify(seen[0].request.messages[0])).toContain('Studio instructions')
  // The saved chat is loaded for the next message: the model sees the first one again.
  const again = await session.run(f.input('thanks'), f.run({ model: run.model }))
  expect(again.checkpoint.data.sessionId).toBe(result.checkpoint.data.sessionId)
  expect(JSON.stringify(seen.at(-1).request.messages)).toContain('make the file')
}, 60_000)

it('finds ithaca, or the old studio-cli where only that is installed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-cli-plugin-path-'))
  const env = { PATH: dir }
  expect(plugin.binaryPath({}, env)).toBe('ithaca')
  await writeFile(join(dir, 'studio-cli'), '')
  expect(plugin.binaryPath({}, env)).toBe('studio-cli')
  await writeFile(join(dir, 'ithaca'), '')
  expect(plugin.binaryPath({}, env)).toBe('ithaca')
})
