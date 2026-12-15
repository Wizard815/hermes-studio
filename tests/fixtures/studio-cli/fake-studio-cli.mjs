#!/usr/bin/env node
// A stand-in `studio-cli` for the Studio plugin's tests: `--version`, `models --json`, and
// `acp` with one scripted turn (thinking, a tool that asks first, text). It writes what it
// was started with and every request it got to FAKE_STUDIO_CLI_LOG (in its home folder).
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('studio-cli 9.9.9'); process.exit(0) }
if (args[0] === 'models') { console.log(JSON.stringify({ models: ['house-main', 'house-small'], current: 'house-main' })); process.exit(0) }
if (args[0] !== 'acp') process.exit(2)

const home = process.env.STUDIO_CLI_HOME
const log = entry => appendFileSync(join(home, 'fake.log'), `${JSON.stringify(entry)}\n`)
const send = message => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
const file = args[args.indexOf('--append-system-prompt-file') + 1]
log({ started: { cwd: process.cwd(), env: Object.keys(process.env).sort(), model: process.env.STUDIO_CLI_MODEL, base: process.env.STUDIO_CLI_BASE_URL, key: process.env.STUDIO_CLI_API_KEY, instructions: readFileSync(file, 'utf8') } })
const chats = join(home, 'chats.json')
const known = () => existsSync(chats) ? JSON.parse(readFileSync(chats, 'utf8')) : []
const waiting = new Map()
let seq = 0
const ask = (method, params) => new Promise(resolve => { const id = `a${++seq}`; waiting.set(id, resolve); send({ id, method, params }) })
const update = (sessionId, update) => send({ method: 'session/update', params: { sessionId, update } })

createInterface({ input: process.stdin }).on('line', async line => {
  const m = JSON.parse(line)
  if (!m.method) { waiting.get(m.id)?.(m.result); waiting.delete(m.id); return }
  log({ got: m.method, params: m.params })
  const { sessionId } = m.params || {}
  switch (m.method) {
    case 'initialize': return send({ id: m.id, result: { protocolVersion: 1 } })
    case 'session/new': { const id = `chat-${known().length + 1}`; writeFileSync(chats, JSON.stringify([...known(), id])); return send({ id: m.id, result: { sessionId: id } }) }
    case 'session/load': return known().includes(sessionId) ? send({ id: m.id, result: null }) : send({ id: m.id, error: { code: -32602, message: `no saved chat "${sessionId}"` } })
    case 'session/set_mode': case 'session/set_model': return send({ id: m.id, result: null })
    case 'session/cancel': return process.exit(0)
    case 'session/prompt': {
      const text = m.params.prompt.filter(block => block.type === 'text').map(block => block.text).join(' ')
      if (text.includes('hang')) return
      update(sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking. ' } })
      if (text.includes('tool')) update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'On it.' } })
      if (text.includes('tool')) {
        const call = { toolCallId: 'call-1', title: 'bash: rm -rf build', kind: 'execute', status: 'pending', rawInput: { command: 'rm -rf build' } }
        update(sessionId, { sessionUpdate: 'tool_call', ...call, _meta: { tool: 'bash' } })
        const answer = await ask('session/request_permission', { sessionId, toolCall: call, options: [], _meta: { tool: 'bash', reason: 'this mode asks before commands', summary: 'rm -rf build' } })
        log({ answer })
        const yes = answer?.outcome?.outcome === 'selected' && answer.outcome.optionId === 'once'
        update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'call-1', status: 'in_progress', title: call.title, rawInput: call.rawInput, _meta: { tool: 'bash' } })
        update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'call-1', status: yes ? 'completed' : 'failed', rawOutput: yes ? 'removed' : 'The user said no.' })
      }
      update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done: ' } })
      update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
      return send({ id: m.id, result: { stopReason: 'end_turn', _meta: { usage: { inputTokens: 120, outputTokens: 7, costUsd: 0 } } } })
    }
    default: if (m.id !== undefined) send({ id: m.id, error: { code: -32601, message: 'unknown' } })
  }
})
