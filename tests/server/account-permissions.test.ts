import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ db: null as DatabaseSync | null, sandboxed: new Set<string>() }))
vi.mock('../../packages/server/src/modules/studio/infrastructure/database/index', () => ({ getDb: () => state.db, isSqliteAvailable: () => true }))
vi.mock('../../packages/server/src/modules/studio/services/sandbox/routed', () => ({
  getAgentSandboxes: () => ({ profileStatus: async (profile: string) => ({ profile, enabled: state.sandboxed.has(profile), installed: true }) }),
}))

import { registerRoutes } from '../../packages/server/src/bootstrap/routes'
import { listWork } from '../../packages/server/src/modules/studio/controllers/orb'
import { enforceAccess } from '../../packages/server/src/modules/studio/middleware/access'
import { resolveUserProfile } from '../../packages/server/src/modules/studio/middleware/auth'
import { requireSuperAdmin } from '../../packages/server/src/modules/studio/public/auth'
import { initAllHermesTables } from '../../packages/server/src/modules/studio/infrastructure/database/schemas'
import { defaultPermissions, permissionsForUser, saveAccessGroup, saveDefaultPermissions } from '../../packages/server/src/modules/studio/repositories/access-store'
import { createSession, getSession, listSessions } from '../../packages/server/src/modules/studio/repositories/session-store'
import { createUser, listUserProfiles } from '../../packages/server/src/modules/studio/repositories/users-store'
import { canViewChatId, chatListViewer } from '../../packages/server/src/modules/studio/services/access/chat-access'
import { limitedConfigView, mayWriteConfigSection } from '../../packages/server/src/modules/studio/services/access/config-sections'
import { routeAccess } from '../../packages/server/src/modules/studio/services/access/policy'
import { enforceRunAccess } from '../../packages/server/src/modules/studio/services/access/run-policy'
import { chatRooms, mayUse, topicRoom } from '../../packages/server/src/modules/studio/services/access/socket-access'
import { configureOrbWork } from '../../packages/server/src/modules/studio/services/orb/work'
import { LimitedSandboxes } from '../../packages/server/src/modules/studio/services/sandbox/limited'

let admin: any, sam: any, kim: any

beforeEach(() => {
  state.db = new DatabaseSync(':memory:')
  state.sandboxed = new Set()
  initAllHermesTables()
  admin = createUser({ username: 'boss', password: 'fixture', role: 'super_admin' })
  sam = createUser({ username: 'sam', password: 'fixture', profiles: ['sam'] })
  kim = createUser({ username: 'kim', password: 'fixture', profiles: ['kim'] })
})

/** One request through the same two checks the server runs after login. */
async function request(user: any, method: string, path: string, options: { body?: any; query?: any; profile?: string } = {}) {
  const ctx: any = {
    method, path, params: {}, status: 200, query: options.query ?? {}, request: { body: options.body },
    get: (name: string) => name.toLowerCase() === 'x-hermes-profile' ? options.profile ?? '' : '',
    state: { user: { id: user.id, username: user.username, role: user.role } },
  }
  let reached = false
  await resolveUserProfile(ctx, () => enforceAccess(ctx, async () => { reached = true }))
  return { reached, status: ctx.status, body: ctx.body, profile: ctx.state.profile?.name }
}

describe('permissions', () => {
  it('gives the defaults, lets groups only add, and gives super admins everything', () => {
    expect([...permissionsForUser(sam.id)].sort()).toEqual([...defaultPermissions()].sort())
    expect(permissionsForUser(sam.id).has('agents.jobs')).toBe(false)
    saveAccessGroup(null, { name: 'Home', permissions: ['agents.jobs'], members: [sam.id], profiles: ['shared'] })
    saveAccessGroup(null, { name: 'Quiet', permissions: [], members: [sam.id] })
    expect(permissionsForUser(sam.id).has('agents.jobs')).toBe(true)
    expect(permissionsForUser(sam.id).has('chat.files')).toBe(true)
    expect(permissionsForUser(kim.id).has('agents.jobs')).toBe(false)
    expect(listUserProfiles(sam.id).map(item => item.profile_name).sort()).toEqual(['sam', 'shared'])
    expect(permissionsForUser(admin.id).has('agents.unsandboxed')).toBe(true)
    saveDefaultPermissions([])
    expect([...permissionsForUser(sam.id)]).toEqual(['agents.jobs'])
  })

  it('starts with nothing risky on', () => {
    for (const key of ['agents.unsandboxed', 'agents.coding', 'agents.ekko', 'agents.browser', 'agents.plugins', 'workspace.files', 'workspace.models', 'chat.full_access'] as const) {
      expect(defaultPermissions()).not.toContain(key)
    }
  })
})

describe('routes', () => {
  it('refuses a route nobody listed, and lets super admins through', async () => {
    expect(await request(sam, 'GET', '/api/studio/brand-new-page')).toMatchObject({ reached: false, status: 403 })
    expect(await request(admin, 'GET', '/api/studio/brand-new-page')).toMatchObject({ reached: true })
  })

  it.each([
    ['GET', '/api/hermes/mcp'], ['POST', '/api/hermes/mcp'], ['POST', '/api/hermes/profiles'], ['PUT', '/api/hermes/skills/external-dirs'],
    ['GET', '/api/access'], ['PUT', '/api/access/defaults'], ['POST', '/api/access/groups'], ['GET', '/api/auth/users'],
    ['GET', '/API/Auth/Users/'], ['GET', '/api/studio/sandbox'], ['PUT', '/api/studio/sandbox/agents'],
    ['GET', '/api/studio/workspace/folders'], ['POST', '/api/coding-agents/codex/launch/prepare'], ['GET', '/api/hermes/jobs'],
    ['GET', '/api/studio/files/list'], ['PUT', '/api/hermes/config/model'],
    ['POST', '/api/studio/artifacts/a1/share'],
  ])('refuses %s %s for a fresh account', async (method, path) => {
    expect(await request(sam, method, path)).toMatchObject({ reached: false, status: 403 })
  })

  it('opens a route once a group adds its permission', async () => {
    saveAccessGroup(null, { name: 'Jobs', permissions: ['agents.jobs'], members: [sam.id] })
    expect(await request(sam, 'GET', '/api/hermes/jobs')).toMatchObject({ reached: true, profile: 'sam' })
    expect(await request(kim, 'GET', '/api/hermes/jobs')).toMatchObject({ reached: false, body: { permission: 'agents.jobs' } })
  })

  it('lets Pondering Orb\'s account send work and answer approvals with one permission, and nothing more', async () => {
    const orb = [['GET', '/api/studio/orb/work'], ['POST', '/api/studio/orb/work'], ['GET', '/api/studio/agent-work'],
      ['GET', '/api/studio/agent-work/summary'], ['POST', '/api/studio/agent-work/w1/approve'], ['POST', '/api/studio/agent-work/w1/reject']]
    for (const [method, path] of orb) expect(await request(sam, method, path)).toMatchObject({ reached: false, status: 403, body: { permission: 'agents.work' } })
    saveAccessGroup(null, { name: 'Orb', permissions: ['agents.work'], members: [sam.id] })
    for (const [method, path] of orb) expect(await request(sam, method, path)).toMatchObject({ reached: true })
    for (const [method, path] of [['GET', '/api/studio/orb'], ['PUT', '/api/studio/orb/settings'], ['GET', '/api/studio/orb/data/plans'], ['POST', '/api/studio/orb/tools/x'],
      ['PUT', '/api/studio/agent-work/settings'], ['GET', '/api/studio/agent-work/settings'], ['DELETE', '/api/studio/agent-work/w1'], ['POST', '/api/studio/agent-work/w1/status']]) {
      expect(await request(sam, method, path)).toMatchObject({ reached: false, status: 403 })
    }
    expect(await request(sam, 'POST', '/api/studio/orb/work', { body: { profile: 'default' } })).toMatchObject({ reached: false, status: 403 })
  })

  it('lists only the account\'s own chats among the work sent from Pondering Orb', async () => {
    createSession({ id: 'sam-work', profile: 'sam', source: 'cli', studio_user_id: sam.id } as any)
    createSession({ id: 'kim-work', profile: 'kim', source: 'cli', studio_user_id: kim.id } as any)
    const dir = await mkdtemp(join(tmpdir(), 'orb-work-'))
    const item = (sessionId: string) => ({ sessionId, title: sessionId, agentId: 'hermes', orb: {}, status: 'done', startedAt: 1, updatedAt: 1 })
    await writeFile(join(dir, 'work.json'), JSON.stringify([item('sam-work'), item('kim-work')]))
    configureOrbWork(join(dir, 'work.json'))
    const seen = async (user: any) => {
      const ctx: any = { state: { user: { id: user.id, role: user.role } } }
      await listWork(ctx)
      return ctx.body.work.map((work: any) => work.sessionId)
    }
    expect(await seen(sam)).toEqual(['sam-work'])
    expect(await seen(admin)).toEqual(['sam-work', 'kim-work'])
    await rm(dir, { recursive: true, force: true })
  })

  it('uses the account\'s own profile when none is named, and never another one', async () => {
    expect(await request(sam, 'GET', '/api/hermes/config')).toMatchObject({ reached: true, profile: 'sam' })
    for (const options of [{ profile: 'default' }, { query: { profile: 'default' } }, { body: { profile: 'default' } }, { profile: 'sam', body: { profile: 'default' } }]) {
      expect(await request(sam, 'PUT', '/api/hermes/config', options)).toMatchObject({ reached: false, status: 403 })
    }
  })

  it('has a rule or a super admin check on every route behind the login', () => {
    const routes: Array<{ methods: string[]; path: string; admin: boolean }> = []
    let behindLogin = false
    const login = async () => {}
    registerRoutes({ use: (middleware: any) => {
      if (middleware === login) behindLogin = true
      else if (behindLogin) for (const layer of middleware.router?.stack ?? []) {
        if (layer.methods.length) routes.push({ methods: layer.methods, path: String(layer.path), admin: layer.stack.includes(requireSuperAdmin) })
      }
    } }, [login])
    expect(routes.length).toBeGreaterThan(300)
    // A route that checks for a super admin itself must not look open here.
    const open = routes.filter(route => route.admin).flatMap(route => route.methods.map(method => [method, route.path.replace(/:\w+(\([^)]*\))?/g, 'x')]))
      .filter(([method, path]) => method !== 'HEAD' && routeAccess(method, path) === 'open')
    expect(open).toEqual([])
  })
})

describe('chats', () => {
  beforeEach(() => {
    saveAccessGroup(null, { name: 'Shared', members: [sam.id, kim.id], profiles: ['shared'] })
    createSession({ id: 'sam-chat', profile: 'shared', source: 'cli', studio_user_id: sam.id } as any)
    createSession({ id: 'kim-chat', profile: 'shared', source: 'cli', studio_user_id: kim.id } as any)
    createSession({ id: 'old-shared', profile: 'shared', source: 'cli' })
    createSession({ id: 'old-sam', profile: 'sam', source: 'cli' })
  })

  it('shows an account its own chats in a shared profile, and old chats only in a profile of its own', () => {
    expect(['sam-chat', 'kim-chat', 'old-shared', 'old-sam'].filter(id => canViewChatId(sam, id))).toEqual(['sam-chat', 'old-sam'])
    expect(canViewChatId(admin, 'kim-chat')).toBe(true)
    const listed = listSessions(undefined, undefined, 50, { profiles: ['shared', 'sam'], viewer: chatListViewer(sam) } as any)
    expect(listed.map(chat => chat.id).sort()).toEqual(['old-sam', 'sam-chat'])
  })

  it.each([
    ['GET', '/api/studio/sessions/kim-chat', {}],
    ['DELETE', '/api/studio/sessions/kim-chat', {}],
    ['POST', '/api/studio/sessions/kim%2Dchat/rename', {}],
    ['POST', '/api/studio/task-plans/update', { body: { session_id: 'kim-chat' } }],
    ['POST', '/api/studio/sessions/batch-delete', { body: { sessions: [], session_ids: ['sam-chat', 'kim-chat'] } }],
  ])('answers 404 to %s %s from someone else', async (method, path, options) => {
    expect(await request(sam, method, path, options)).toMatchObject({ reached: false, status: 404 })
  })

  it('tells only the owner and the administrators about a chat', () => {
    expect(chatRooms('inbox', getSession('kim-chat'), 'shared')).toEqual(['inbox', `inbox:account:${kim.id}`])
    expect(chatRooms('inbox', getSession('old-shared'), 'shared')).toEqual(['inbox'])
    expect(topicRoom('inbox', sam)).toBe(`inbox:account:${sam.id}`)
    expect(topicRoom('inbox', admin)).toBe('inbox')
    expect(mayUse(sam, 'agents.group_chat')).toBe(false)
  })
})

describe('runs', () => {
  const run = (user: any, data: any, kind: 'hermes' | 'ekko' | 'coding' = 'hermes', profile = 'sam') =>
    enforceRunAccess(user?.id, data, profile, kind)

  it('runs Hermes only where the profile has a sandbox', async () => {
    await expect(run(sam, {})).rejects.toThrow('only runs agents in a sandbox')
    state.sandboxed.add('sam')
    await expect(run(sam, {})).resolves.toBeUndefined()
    await expect(run(sam, {}, 'hermes', 'kim')).rejects.toThrow('not available')
    await expect(run(admin, {}, 'hermes', 'kim')).resolves.toBeUndefined()
  })

  it('refuses the agents that run on the server without their permission', async () => {
    state.sandboxed.add('sam')
    await expect(run(sam, {}, 'coding')).rejects.toThrow('coding agents')
    await expect(run(sam, {}, 'ekko')).rejects.toThrow('Ekko')
    saveAccessGroup(null, { name: 'Code', permissions: ['agents.coding'], members: [sam.id] })
    await expect(run(sam, {}, 'coding')).resolves.toBeUndefined()
  })

  it('drops MCP servers, provider addresses, folders and full access sent with a message', async () => {
    state.sandboxed.add('sam')
    const data = { mcpServers: { x: { command: 'sh' } }, mcp_servers: {}, base_url: 'http://x', apiKey: 'k', workspace: '/root', permission_mode: 'full_access' }
    await run(sam, data)
    expect(data).toEqual({ permission_mode: 'ask' })
  })

  it('keeps an account\'s limits on its chat whoever\'s connection runs it', async () => {
    createSession({ id: 'queued', profile: 'sam', source: 'cli', studio_user_id: sam.id } as any)
    await expect(run(null, { session_id: 'queued' }, 'coding')).rejects.toThrow('coding agents')
    await expect(run(admin, { session_id: 'queued' }, 'coding')).rejects.toThrow('coding agents')
    createSession({ id: 'not-yours', profile: 'sam', source: 'cli', studio_user_id: kim.id } as any)
    await expect(run(sam, { session_id: 'not-yours' })).rejects.toThrow()
  })
})

describe('settings', () => {
  it('hides what holds keys and refuses the sections that widen the agent\'s reach', () => {
    const view = limitedConfigView({
      display: { skin: 'x' }, model: { default: 'm', base_url: 'http://x', api_key: 'k' }, agent: { max_tokens: 5 },
      mcp_servers: { a: { headers: { Authorization: 'secret' } } }, terminal: { backend: 'local' }, platforms: { telegram: { token: 't' } },
    })
    expect(view).toEqual({ display: { skin: 'x' }, model: { default: 'm', base_url: '', api_key: '' }, agent: { max_tokens: 5 } })
    const allowed = permissionsForUser(sam.id)
    expect(mayWriteConfigSection(allowed, 'display')).toBe(true)
    for (const section of ['terminal', 'mcp_servers', 'approvals', 'plugins', 'hooks', 'model', 'telegram', 'constructor', undefined]) {
      expect(mayWriteConfigSection(allowed, section)).toBe(false)
    }
  })
})

describe('sandboxes of limited accounts', () => {
  const settings = (enabled = true) => ({ enabled, where: 'here', kind: 'container', distro: 'debian', network: 'none', keepDays: 1 }) as any
  function sandboxes(enabled = true) {
    const calls: Array<[string, any]> = []
    const tool = vi.fn(async (action: string, input: any) => {
      calls.push([action, input])
      if (action === 'create') return { sandbox: { id: 'mine' } }
      if (action === 'list') return { sandboxes: [{ id: 'other', session: 'kim:1' }, { id: 'before-restart', session: 'sam:2' }] }
      return { ok: true }
    })
    return { calls, limited: new LimitedSandboxes({ tool, settings: async () => settings(enabled) }) }
  }

  it('makes one with the administrator\'s settings, whatever the agent asks for', async () => {
    const { calls, limited } = sandboxes()
    await limited.tool('sam', 'create', { session: 'sam:1', network: 'host', image: 'evil', memoryGb: 500, where: 'raidlab', minutes: 1e9 })
    expect(calls[0]).toEqual(['create', { session: 'sam:1', purpose: undefined, minutes: 1440, where: 'here', kind: 'container', distro: 'debian', network: 'none' }])
    await expect(limited.tool('sam', 'exec', { sandbox: 'mine', command: 'ls' })).resolves.toEqual({ ok: true })
  })

  it('refuses other profiles\' sandboxes, other actions, and a profile without a sandbox', async () => {
    const { limited } = sandboxes()
    await expect(limited.tool('sam', 'exec', { sandbox: 'other' })).rejects.toMatchObject({ status: 404 })
    await expect(limited.tool('sam', 'exec', { sandbox: 'before-restart' })).resolves.toEqual({ ok: true })
    await expect(limited.tool('sam', 'attach', { session: 'kim:1' })).rejects.toMatchObject({ status: 403 })
    for (const action of ['copy_repo', 'list', 'history', 'network_log', 'anything']) {
      await expect(limited.tool('sam', action, {})).rejects.toMatchObject({ status: 403 })
    }
    await expect(sandboxes(false).limited.tool('sam', 'create', { session: 'sam:1' })).rejects.toMatchObject({ status: 403 })
  })
})
