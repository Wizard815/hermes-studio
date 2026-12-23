import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createServer, type Server } from 'node:net'
import { once } from 'node:events'
import YAML from 'js-yaml'

// A chat with a Provider but no model. Hermes's own config only knows Studio's gateway
// Provider, so a Studio Provider ID sent as is fails with "Unknown provider 'custom:argos'".
const fixture = vi.hoisted(() => ({ home: '' }))
vi.mock('../../packages/server/src/modules/studio/public/config', () => ({ config: { get appHome() { return fixture.home }, port: 18648 } }))
vi.mock('../../packages/server/src/modules/studio/repositories/users-store', () => ({
  findUserById: (id: number | string) => ({ id: Number(id), status: 'active' }),
  getDefaultProfileForUser: () => 'default',
  listUsers: () => [{ id: 1, status: 'active', profiles: ['default'] }],
}))
vi.mock('../../packages/server/src/modules/studio/public/app-config', () => ({ readAppConfig: async () => ({}), providerDisplayLabel: (_config: any, _profile: string, _provider: string, label: string) => label, invalidateAppConfigCache: () => {} }))

import { configureProviderSources, importAccountProviders, withProviderAccount } from '../../packages/server/src/modules/studio/public/provider-account'
import { configureProviderProjection } from '../../packages/server/src/modules/studio/public/provider-projection'
import { AgentBridgeClient } from '../../packages/server/src/modules/hermes/services/bridge/client'

const chatModel = 'llamacpp-rocm/gemma/chat'
let source: string
let backend: Server
let received: any[]
let bridge: AgentBridgeClient

async function setDefault(model: Record<string, unknown>) {
  await writeFile(join(source, 'config.yaml'), YAML.dump({ model,
    custom_providers: ['argos', 'other'].map(name => ({ name, base_url: `https://${name}.invalid/v1`, key_env: `${name.toUpperCase()}_KEY` })) }))
}

beforeEach(async () => {
  vi.stubEnv('HERMES_WEB_UI_DISABLE_PROVIDER_PROJECTION', undefined)
  fixture.home = await mkdtemp(join(tmpdir(), 'studio-missing-model-'))
  source = join(fixture.home, 'legacy')
  await mkdir(source, { recursive: true })
  await writeFile(join(source, '.env'), 'ARGOS_KEY=test-key\nOTHER_KEY=test-key\n')
  configureProviderSources({ profileDir: () => source, profiles: () => ['default'], environmentKeys: [], environmentMap: {} })
  configureProviderProjection(async () => [{ provider: 'custom:argos', models: [chatModel] }])
  received = []
  backend = createServer(socket => {
    let buffer = ''
    socket.setEncoding('utf8').on('data', text => {
      buffer += text
      if (!buffer.endsWith('\n')) return
      received.push(JSON.parse(buffer))
      socket.end('{"ok":true}\n')
    })
  }).listen(0, '127.0.0.1')
  await once(backend, 'listening')
  bridge = new AgentBridgeClient({ endpoint: `tcp://127.0.0.1:${(backend.address() as { port: number }).port}` })
})
afterEach(async () => {
  vi.unstubAllEnvs()
  backend.close()
  await rm(fixture.home, { recursive: true, force: true })
})

const chat = (options: { model?: string; provider?: string }) => withProviderAccount(1, async () => {
  await importAccountProviders()
  return bridge.chat('session', 'hello', undefined, undefined, 'default', options)
})

it('runs a chat with no model on the profile default of the same Provider, through the gateway', async () => {
  await setDefault({ provider: 'custom:argos', default: chatModel })
  await chat({ provider: 'custom:argos' })
  expect(received[0]).toMatchObject({ provider: 'ekkostudio', model: `argos/${chatModel}`, gateway_runtime: { provider: 'custom' } })
})

it.each([
  ['no default model', { provider: 'custom:argos' }],
  ['a default on another Provider', { provider: 'custom:other', default: 'other-model' }],
])('asks for a model instead of sending Hermes an unknown Provider: %s', async (_name, model) => {
  await setDefault(model)
  await expect(chat({ provider: 'custom:argos' })).rejects.toThrow(/no model/i)
  expect(received).toEqual([])
})

it('leaves Providers Studio does not own, and disabled projection, to Hermes', async () => {
  await setDefault({ provider: 'custom:argos' })
  await chat({ provider: 'auto' })
  vi.stubEnv('HERMES_WEB_UI_DISABLE_PROVIDER_PROJECTION', '1')
  await chat({ provider: 'custom:argos' })
  expect(received.map(item => item.provider)).toEqual(['auto', 'custom:argos'])
})
