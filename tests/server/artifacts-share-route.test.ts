import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import bodyParser from '@koa/bodyparser'
import Koa from 'koa'
import { artifactPublicRoutes, artifactRoutes } from '../../packages/server/src/modules/studio/routes/artifacts'
import { ArtifactsFile, closeArtifacts, configureArtifacts } from '../../packages/server/src/modules/studio/services/studio-artifacts'

/** The real routes: links open before sign-in, and only a person makes one. */
let server: Server
let base = ''
let dir = ''
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'artifact-share-'))
  configureArtifacts({ file: new ArtifactsFile(join(dir, 'artifacts.json')) })
  const app = new Koa()
  app.use(bodyParser())
  app.use(artifactPublicRoutes.routes())
  app.use(async (ctx, next) => {
    const who = ctx.get('x-test-who')
    if (!who) ctx.throw(401)
    ctx.state.user = { id: 7, role: 'user' }
    if (who === 'agent') ctx.state.agentRunCredential = true
    await next()
  })
  app.use(artifactRoutes.routes())
  server = createServer(app.callback())
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(async () => {
  closeArtifacts()
  await new Promise(done => server.close(done))
  await rm(dir, { recursive: true, force: true })
})

const call = async (method: string, path: string, who: string, body?: unknown) => {
  const answer = await fetch(`${base}/api/studio/artifacts${path}`, { method, headers: { 'x-test-who': who, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  return { status: answer.status, body: await answer.json() as any }
}

describe('Artifacts: the share routes', () => {
  it('opens without a login, sandboxed and unlisted, and stops at once', async () => {
    const { body: { artifact } } = await call('POST', '', 'person', { type: 'document', title: 'Plan', content: '# Our plan' })
    const shared = await call('POST', `/${artifact.id}/share`, 'person', { days: 7 })
    const link = base + shared.body.artifact.share.path
    const page = await fetch(link)
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('Our plan')
    const csp = page.headers.get('content-security-policy')!
    expect(csp).toMatch(/^sandbox allow-scripts/)
    expect(csp).not.toContain('allow-same-origin')
    expect(csp).toContain("connect-src 'none'")
    expect(page.headers.get('x-robots-tag')).toContain('noindex')
    expect(page.headers.get('cache-control')).toBe('no-store')
    await call('DELETE', `/${artifact.id}/share`, 'person')
    const gone = await fetch(link)
    const never = await fetch(`${base}/shared/artifacts/${'a'.repeat(43)}`)
    expect([gone.status, never.status]).toEqual([404, 404])
    expect(await gone.text()).toBe(await never.text())
  })

  it('an agent can neither make, stop nor read a link', async () => {
    const { body: { artifact } } = await call('POST', '', 'person', { type: 'document', content: '# A' })
    expect((await call('POST', `/${artifact.id}/share`, 'agent', { days: 7 })).status).toBe(403)
    await call('POST', `/${artifact.id}/share`, 'person', { days: 7 })
    expect((await call('DELETE', `/${artifact.id}/share`, 'agent')).status).toBe(403)
    expect((await call('GET', `/${artifact.id}`, 'agent')).body.artifact.share.path).toBe('')
    const listed = (await call('GET', '', 'agent')).body.artifacts
    expect(JSON.stringify(listed)).not.toContain('/shared/artifacts/')
    expect((await call('GET', `/${artifact.id}`, 'person')).body.artifact.share.path).toMatch(/^\/shared\/artifacts\//)
  })
})
