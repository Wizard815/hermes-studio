import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { startAcp } from './acp.mjs'

/**
 * Ithaca as an agent you can pick for a Studio chat (docs/ithaca.md#inside-studio).
 *
 * Every message starts the real `ithaca acp` program in the chat's folder, loads the
 * chat it saved last time, sends the message and passes what happens back to Studio:
 * text, thinking, tool calls, and Ithaca's own permission asks as Studio approvals.
 * So the wall is Ithaca's (modes, deny rules, wrecking commands), not this file's.
 *
 * Two ways to run it:
 * - "scoped": the model you pick in Studio. Ithaca gets Studio's model address and a
 *   key that only lasts for this message, its own home folder per Studio user and profile,
 *   and none of the Studio server's own keys.
 * - "global" (off until `ownSetup` is ticked, super admins only): Ithaca as it is set
 *   up on this machine: its config, its models, its house add-ons, its saved chats (the
 *   same ones `ithaca -r` shows in a terminal).
 */

const VERSION_TIMEOUT_MS = 5000
const MODELS_TIMEOUT_MS = 15000
const MAX_TOOL_TEXT = 200_000
const MAX_HISTORY_CHARS = 12_000
const MAX_IMAGE_BYTES = 20 * 1024 * 1024
/** What an Ithaca started for Studio's model may see of the Studio server's environment. */
const PLAIN_ENV = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'TERM', 'TMPDIR', 'TEMP', 'TMP',
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy',
  'SystemRoot', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PATHEXT', 'COMSPEC']
const ADMIN_TTL_MS = 60_000

export function binaryPath(config = {}, env = process.env) {
  const set = String(config.binary || env.STUDIO_CLI_BIN || '').trim()
  if (set) return set
  // A machine set up before the rename only has studio-cli on its PATH.
  const onPath = name => String(env.PATH || '').split(delimiter).some(dir => dir && existsSync(join(dir, name)))
  return !onPath('ithaca') && onPath('studio-cli') ? 'studio-cli' : 'ithaca'
}

function run(file, args, { env, timeout, signal }) {
  return new Promise((resolve, reject) => execFile(file, args, { env, timeout, signal, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
    (error, stdout) => error ? reject(error) : resolve(String(stdout))))
}

/** `ithaca --version` prints "ithaca 0.5.0". */
export async function status(binary, env = process.env, signal) {
  try {
    const version = (await run(binary, ['--version'], { env, timeout: VERSION_TIMEOUT_MS, signal })).trim().replace(/^(ithaca|studio-cli)\s+/, '')
    return { installed: true, version, source: 'system', path: binary }
  } catch (error) {
    if (error?.code === 'ENOENT') return { installed: false, version: '', source: 'not-installed', error: `The ithaca program wasn't found (${binary}). Install it on the Studio machine or set STUDIO_CLI_BIN.` }
    return { installed: false, version: '', source: 'not-installed', path: binary, error: `ithaca didn't answer: ${String(error?.message || error).slice(0, 300)}` }
  }
}

/** The environment of a scoped run: plain things only, then Studio's model for this message. */
export function scopedEnv(model, home, env = process.env) {
  const out = {}
  for (const name of PLAIN_ENV) if (env[name] !== undefined) out[name] = env[name]
  return {
    ...out,
    STUDIO_CLI_HOME: home,
    STUDIO_CLI_BASE_URL: String(model.baseUrl).replace(/\/+$/, ''),
    STUDIO_CLI_API_KEY: model.token,
    STUDIO_CLI_MODEL: model.model,
    ...(model.reasoningEffort ? { STUDIO_CLI_EFFORT: model.reasoningEffort } : {}),
    // One chat per Studio chat: no standing coordinator inside Studio's copy.
    STUDIO_CLI_COORDINATOR: 'off',
  }
}

/** Studio's run-scoped MCP entries in the shape ACP's session/new takes. */
export function acpMcpServers(servers = {}) {
  const pairs = value => Object.entries(value && typeof value === 'object' ? value : {}).map(([name, v]) => ({ name, value: String(v) }))
  const list = []
  for (const [name, server] of Object.entries(servers)) {
    if (!server || typeof server !== 'object') continue
    if (typeof server.url === 'string' && server.url) list.push({ type: 'http', name, url: server.url, headers: pairs(server.headers) })
    else if (typeof server.command === 'string' && server.command) list.push({ name, command: server.command, args: Array.isArray(server.args) ? server.args.map(String) : [], env: pairs(server.env || server.environment) })
  }
  return list
}

const plain = parts => parts.map(part => part.type === 'text' ? part.text : `[${part.type}: ${part.name}]`).join('\n').trim()

/** What was said before Ithaca joined a chat (or after its saved chat was lost), cut to fit. */
export function earlier(history) {
  const lines = []
  let size = 0
  for (const message of [...history].reverse()) {
    if (message.role !== 'user' && message.role !== 'assistant') continue
    const text = plain(message.content)
    if (!text) continue
    const line = `${message.role === 'user' ? 'User' : 'Assistant'}: ${text}`
    if (size + line.length > MAX_HISTORY_CHARS) { if (!lines.length) lines.push(`${line.slice(0, MAX_HISTORY_CHARS)}…`); break }
    lines.push(line); size += line.length
  }
  if (!lines.length) return ''
  return `Earlier in this chat, before you joined it (for context only; it is not a new request):\n${lines.reverse().join('\n\n')}\n\nThe new message:\n`
}

async function promptBlocks(input, attachments) {
  const blocks = []
  for (const part of input) {
    if (part.type === 'text') { if (part.text) blocks.push({ type: 'text', text: part.text }); continue }
    const file = await attachments.resolve(part.assetId)
    if (part.type === 'image' && file.size <= MAX_IMAGE_BYTES) {
      blocks.push({ type: 'image', mimeType: part.mediaType, data: Buffer.from(await attachments.read(part.assetId)).toString('base64') })
    } else {
      // Ithaca reads the file itself (documents become Markdown there).
      blocks.push({ type: 'resource_link', name: part.name, uri: pathToFileURL(file.localPath).href, mimeType: part.mediaType })
    }
  }
  return blocks
}

function clip(text) {
  const value = String(text ?? '')
  return value.length > MAX_TOOL_TEXT ? `${value.slice(0, MAX_TOOL_TEXT)}\n… (cut: ${value.length - MAX_TOOL_TEXT} more characters)` : value
}

/** Studio's "Full Access" and "Ask" as Ithaca modes. */
export const cliMode = permissionMode => permissionMode === 'full_access' ? 'full' : 'ask'

export function createAdminCheck(now = Date.now) {
  const known = new Map()
  return async function isSuperAdmin(run) {
    const key = String(run.identity?.userId ?? '')
    const hit = known.get(key)
    if (hit && now() - hit.at < ADMIN_TTL_MS) return hit.ok
    let ok = false
    try { ok = (await run.host.request('/api/studio/super-admin'))?.superAdmin === true }
    catch {
      try { ok = (await run.host.request('/api/auth/me'))?.user?.role === 'super_admin' } catch { ok = false }
    }
    known.set(key, { ok, at: now() })
    return ok
  }
}

/**
 * One message: start ithaca, load or make its chat, send, pass events on.
 * `saved` is the Ithaca chat id kept in the checkpoint; the new one is returned.
 */
export async function runTurn({ binary, env, input, run, saved, start = startAcp }) {
  const { signal } = run
  signal.throwIfAborted()
  await mkdir(run.paths.runtimeDir, { recursive: true, mode: 0o700 })
  const promptFile = join(run.paths.runtimeDir, 'studio-instructions.txt')
  const instructions = input.instructions.map(item => item.text.trim()).filter(Boolean).join('\n\n')
  await writeFile(promptFile, instructions, { mode: 0o600 })

  let text = '', sessionId = '', afterTool = false
  const open = new Map()
  let chain = Promise.resolve(), emitError = null
  // Events go out in order; one that Studio refuses stops the run.
  const emit = event => { chain = chain.then(() => emitError ? undefined : run.output.emit(event)).catch(error => { emitError ||= error }) }
  const finishTool = (callId, failed, output) => {
    if (!open.has(callId)) return
    open.delete(callId)
    emit(failed ? { type: 'tool.failed', callId, error: clip(output) || 'The tool failed.' } : { type: 'tool.completed', callId, result: clip(output) })
  }
  const startTool = (callId, name, rawInput) => {
    if (!callId || open.has(callId)) return
    afterTool = true
    open.set(callId, name)
    emit({ type: 'tool.started', callId, name, input: rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput) ? rawInput : {} })
  }

  const onUpdate = params => {
    const update = params.update || {}
    if (params.sessionId !== sessionId) return
    switch (update.sessionUpdate) {
      case 'agent_message_chunk': {
        const delta = update.content?.text
        if (typeof delta === 'string' && delta) {
          // Words before and after a tool call are separate paragraphs, not one run-on line.
          const piece = afterTool && text && !/\n$/.test(text) ? `\n\n${delta}` : delta
          afterTool = false; text += piece; emit({ type: 'text.delta', text: piece })
        }
        break
      }
      case 'agent_thought_chunk': {
        const delta = update.content?.text
        if (typeof delta === 'string' && delta) emit({ type: 'reasoning.summary.delta', text: delta })
        break
      }
      case 'tool_call':
      case 'tool_call_update': {
        const callId = String(update.toolCallId || '')
        const name = String(update._meta?.tool || String(update.title || 'tool').split(':')[0])
        if (update.status === 'completed' || update.status === 'failed') {
          startTool(callId, name, update.rawInput)
          finishTool(callId, update.status === 'failed', update.rawOutput ?? '')
        } else {
          startTool(callId, name, update.rawInput)
          if (update.status === 'in_progress') emit({ type: 'status', phase: 'working', message: String(update.title || name).slice(0, 200) })
        }
        break
      }
      default:
    }
  }

  const onRequest = async (method, params) => {
    if (method !== 'session/request_permission') throw new Error(`Studio doesn't answer ${method}`)
    const call = params.toolCall || {}, meta = params._meta || {}
    const callId = String(call.toolCallId || '')
    const name = String(meta.tool || String(call.title || 'tool').split(':')[0])
    startTool(callId, name, call.rawInput)
    // In Full Access, Studio says Yes to every ask without showing it. What Ithaca still
    // asks about in its own full mode (commands that can wreck the machine, reading keys,
    // an auditor or hook doubt) must not pass that way: nobody saw it, so the answer is no.
    if (run.permissionMode === 'full_access') {
      emit({ type: 'status', phase: 'working', message: `Ithaca held back ${name}: ${meta.reason || 'it needs your Yes'}. Switch this chat to Ask to decide it yourself.` })
      return { outcome: { outcome: 'selected', optionId: 'no' } }
    }
    await chain
    const answer = await run.interactions.approve({
      operationId: callId || `ask-${Date.now()}`,
      title: String(call.title || name).slice(0, 200),
      details: [meta.reason ? `Ithaca asks because ${meta.reason}.` : 'Ithaca asks before it does this.', meta.summary || ''].filter(Boolean).join('\n\n').slice(0, 4000),
      ...(call.rawInput && typeof call.rawInput === 'object' ? { input: call.rawInput } : {}),
    })
    if (answer.outcome === 'approved') return { outcome: { outcome: 'selected', optionId: 'once' } }
    if (answer.outcome === 'denied') return { outcome: { outcome: 'selected', optionId: 'no' } }
    return { outcome: { outcome: 'cancelled' } }
  }

  const acp = start({
    command: binary, args: ['acp', '--append-system-prompt-file', promptFile], cwd: run.paths.workspaceDir, env,
    onUpdate, onRequest, onStderr: chunk => run.log.warn(String(chunk).slice(0, 2000)),
  })
  // Cancel, then close its input: Ithaca stops the command, ends its background jobs and leaves.
  const stop = () => { if (sessionId) acp.notify('session/cancel', { sessionId }); void acp.close(3000) }
  signal.addEventListener('abort', stop, { once: true })
  try {
    await acp.call('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'hermes-studio', title: 'Hermes Studio', version: '1' } })
    const mcpServers = acpMcpServers(run.mcpServers)
    let resumed = false
    if (saved) {
      try { await acp.call('session/load', { sessionId: saved, cwd: run.paths.workspaceDir, mcpServers }); sessionId = saved; resumed = true }
      catch (error) { if (acp.ended) throw error; run.log.warn(`Ithaca couldn't load its saved chat (${String(error.message).slice(0, 200)}); starting a new one with the chat so far.`) }
    }
    if (!resumed) sessionId = (await acp.call('session/new', { cwd: run.paths.workspaceDir, mcpServers })).sessionId
    await acp.call('session/set_mode', { sessionId, modeId: cliMode(run.permissionMode) })
    if (run.mode === 'global' && run.model.model) await acp.call('session/set_model', { sessionId, modelId: run.model.model })
    const prompt = await promptBlocks(input.input, run.attachments)
    const before = resumed ? '' : earlier(input.history)
    if (before) prompt.unshift({ type: 'text', text: before })
    if (!prompt.length) prompt.push({ type: 'text', text: '(no text)' })
    emit({ type: 'status', phase: 'thinking' })
    const result = await acp.call('session/prompt', { sessionId, prompt })
    signal.throwIfAborted()
    for (const callId of [...open.keys()]) finishTool(callId, true, 'Ithaca ended the turn before this tool answered.')
    await chain
    if (emitError) throw emitError
    const use = result?._meta?.usage
    const tokens = value => Number.isSafeInteger(value) && value >= 0 ? value : null
    return {
      sessionId,
      result: {
        content: [{ type: 'text', text }],
        finishReason: result?.stopReason === 'max_turn_requests' ? 'tool_limit' : result?.stopReason === 'max_tokens' ? 'length' : 'stop',
        ...(use ? { usage: { inputTokens: tokens(use.inputTokens), outputTokens: tokens(use.outputTokens), ...(typeof use.costUsd === 'number' && use.costUsd > 0 ? { costUsd: use.costUsd } : {}), isEstimated: false } } : {}),
      },
    }
  } catch (error) {
    for (const callId of [...open.keys()]) finishTool(callId, true, 'The run stopped before this tool answered.')
    await chain
    signal.throwIfAborted()
    throw error
  } finally {
    signal.removeEventListener('abort', stop)
    await acp.close()
  }
}

export function apply(ctx, deps = {}) {
  const env = deps.env || process.env
  const config = ctx.config || {}
  const binary = binaryPath(config, env)
  const ownSetup = config.ownSetup === true
  const isSuperAdmin = deps.isSuperAdmin || createAdminCheck()
  const start = deps.start || startAcp

  const registration = ctx.extensions.agents.register({
    id: 'agent', name: 'Ithaca', vendor: 'Wizard815', agentApiVersion: 1,
    description: 'The bash-first terminal agent, running on the Studio machine with its own tools and permission wall.',
    getStatus: run => status(binary, env, run.signal),
    management: {
      installGuideUrl: 'https://github.com/Wizard815/hermes-studio/blob/main/docs/ithaca.md#install',
      checkUpdate: async run => {
        const now = await status(binary, env, run.signal)
        return { currentVersion: now.version, latestVersion: now.version, updateAvailable: false, message: 'Ithaca is updated with Studio (or by replacing the program on this machine).' }
      },
    },
    modes: {
      scoped: { protocols: ['chat_completions'] },
      global: {
        async listModels(run) {
          if (!ownSetup) return { status: 'unsupported', source: 'ithaca', scope: 'configured', models: [], message: "Ithaca's own setup is turned off. A super admin can turn it on in this plugin's settings." }
          try {
            const out = JSON.parse(await run_(binary, ['models', '--json'], run.signal))
            const models = (Array.isArray(out.models) ? out.models : []).filter(id => typeof id === 'string' && id).map(id => ({ id, name: id, isDefault: id === out.current }))
            return { status: models.length ? 'ready' : 'empty', source: 'ithaca', scope: 'available', models }
          } catch (error) {
            if (error?.code === 'ENOENT') return { status: 'not_installed', source: 'ithaca', scope: 'available', models: [], message: `The ithaca program wasn't found (${binary}).` }
            return { status: 'error', source: 'ithaca', scope: 'available', models: [], message: `Ithaca couldn't list its models: ${String(error?.stderr || error?.message || error).trim().slice(0, 300)}` }
          }
        },
      },
    },
    features: { surfaces: ['chat', 'group-chat', 'workflow', 'api'], streaming: true, resume: true, permissionModes: ['ask', 'full_access'] },
    runtime: {
      createSession(session) {
        let saved = session.resumeState?.schemaVersion === 1 && typeof session.resumeState.data?.sessionId === 'string' ? session.resumeState.data.sessionId : ''
        let savedMode = saved ? session.resumeState.data.mode : ''
        return {
          async run(input, run) {
            let childEnv
            if (run.mode === 'global') {
              if (!ownSetup) throw new Error("Ithaca's own setup is turned off. Pick a Studio model for this chat, or ask a super admin to turn it on in the plugin's settings.")
              if (!await isSuperAdmin(run)) throw new Error("Only a Studio super admin can use Ithaca's own setup: it has this machine's keys. Pick a Studio model for this chat instead.")
              childEnv = { ...env, ...(run.model.reasoningEffort ? { STUDIO_CLI_EFFORT: run.model.reasoningEffort } : {}) }
            } else {
              const home = join(ctx.paths.dataDir, 'homes', String(run.identity.userId), run.identity.profile)
              await mkdir(home, { recursive: true, mode: 0o700 })
              childEnv = scopedEnv(run.model, home, env)
            }
            // A chat saved under one setup isn't in the other's home folder.
            const turn = await runTurn({ binary, env: childEnv, input, run, saved: savedMode === run.mode ? saved : '', start })
            saved = turn.sessionId; savedMode = run.mode
            return { ...turn.result, checkpoint: { schemaVersion: 1, data: { sessionId: saved, mode: savedMode } } }
          },
          async checkpoint() { return { schemaVersion: 1, data: { sessionId: saved, mode: savedMode } } },
          dispose() {},
        }
      },
    },
  })
  function run_(file, args, signal) { return run(file, args, { env, timeout: MODELS_TIMEOUT_MS, signal }) }
  return () => registration.dispose()
}
