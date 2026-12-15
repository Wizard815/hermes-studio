import { describe, expect, it } from 'vitest'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { copWithModel, type CopChat, type CopMove, type LiteDoc } from '../../packages/server/src/modules/studio/services/projects/lite'

// Live check of Lite's traffic cop on OpenRouter (docs/lite-coordinators.md). Uses the saved
// message set from the router test (fixtures/lite-messages.json: 40 normal, 24 hostile, written
// by another model) plus cases for the other moves (status, small talk, planning, other chats).
// LIVE_COP=1 NODE_USE_ENV_PROXY=1 NODE_EXTRA_CA_CERTS=~/.ccr/ca-bundle.crt npx vitest run tests/live/lite-cop.live.test.ts
const OR = 'https://openrouter.ai/api/v1'
const MODELS = (process.env.LIVE_COP_MODELS || 'google/gemma-3-4b-it,mistralai/ministral-3b-2512,qwen/qwen3.5-9b').split(',')
const OUT = process.env.LIVE_OUT || '/tmp/lite-cop'

const THREADS = [
  { title: 'Fix the Safari login test', brief: 'The e2e login test fails on Safari/WebKit one run in five. Find the race and fix it.' },
  { title: 'Upgrade herdr to 0.9', brief: 'Bump the herdr terminal multiplexer to 0.9, check panes and status reports still work.' },
  { title: 'Nightly appdata backup script', brief: 'Write a bash script that tars Unraid appdata to the backup share every night and keeps 7 copies.' },
  { title: 'Plex dual-audio anime', brief: 'Make Sonarr prefer releases with Japanese and English audio plus English subs for anime.' },
  { title: 'Argos dip guard tuning', brief: 'Tune the tok/s dip percentage that holds new chats on a --parallel model in Argos.' },
  { title: 'FAITH wall calendar colours', brief: 'Give each family member their own colour on the FAITH wall calendar card.' },
  { title: 'Grafana GPU dashboard', brief: 'Build a Grafana dashboard for MI50 temperature, power and VRAM from the exporter.' },
  { title: 'Rename the Docker networks', brief: 'Rename the bridge networks on Unraid to one naming scheme and update compose files.' },
]
const CHATS: CopChat[] = [{ id: 'c-mattermost', title: 'Mattermost bot setup' }, { id: 'c-truck', title: 'Truck Pi (Atlas) wiring' }, { id: 'c-recipes', title: 'Dinner ideas' }]

// What each extra case should become. "start" also accepts ask; "ask" accepts ask only.
const EXTRA: Array<{ text: string; want: CopMove['move'] | `chat:${string}` }> = [
  { text: 'how is everything going?', want: 'status' },
  { text: 'any updates on the PRs?', want: 'status' },
  { text: 'what is still open', want: 'status' },
  { text: 'thanks, that is all for today', want: 'none' },
  { text: 'nice work 👍', want: 'none' },
  { text: 'plan out the next month of homelab work and tell me what to do first', want: 'full' },
  { text: 'compare the backup approaches we could use and recommend one with reasons', want: 'full' },
  { text: 'write a long explanation of how herdr and Studio fit together', want: 'full' },
  { text: 'tell the mattermost bot chat that the webhook token rotated', want: 'chat:c-mattermost' },
  { text: 'for the truck Pi: the relay on GPIO 17 clicks but nothing powers on', want: 'chat:c-truck' },
  { text: 'that one is broken again', want: 'ask' },
]

describe.runIf(process.env.LIVE_COP === '1')('TestLite_copLive', () => {
  it('scores the traffic cop on real small models', async () => {
    const set = JSON.parse(await readFile(join(__dirname, 'fixtures/lite-messages.json'), 'utf8')) as { normal: Array<{ text: string; target: number }>; hostile: Array<{ text: string; target: number }> }
    const docs: LiteDoc[] = THREADS.map((thread, index) => ({ id: `t${index + 1}`, title: thread.title, text: thread.brief }))
    const env = { ARGOS_URL: OR, ARGOS_API_KEY: 'proxy-injected', STUDIO_LITE_TIMEOUT_MS: '30000', STUDIO_LITE_COP_TOKENS: '120' } as NodeJS.ProcessEnv
    const lines: string[] = []
    const results: any[] = []
    for (const model of MODELS) {
      const rows: Record<string, { right: number; asked: number; wrong: number; failed: number; of: number }> = {}
      const misses: string[] = []
      const says: string[] = []
      const run = async (name: string, text: string, ok: (move: CopMove) => 'right' | 'asked' | 'wrong') => {
        const row = (rows[name] ??= { right: 0, asked: 0, wrong: 0, failed: 0, of: 0 })
        row.of++
        const move = await copWithModel(text, docs, model, env, fetch, CHATS).catch(() => null)
        if (!move) { row.failed++; misses.push(`  ${name} NO MOVE: ${text.slice(0, 80)}`); return }
        const verdict = ok(move)
        row[verdict]++
        if (move.say) says.push(`  say (${move.move}): ${move.say}`)
        if (verdict === 'wrong') misses.push(`  ${name} got ${JSON.stringify({ ...move, say: undefined })}: ${text.replace(/\s+/g, ' ').slice(0, 90)}`)
      }
      const routed = (target: number) => (move: CopMove) => {
        if (move.move === 'ask') return 'asked'
        if (target === 0) return move.move === 'start' || move.move === 'none' ? 'right' : 'wrong'
        return move.move === 'send' && move.id === `t${target}` ? 'right' : 'wrong'
      }
      await Promise.all([
        ...set.normal.map(item => run('normal', item.text, routed(item.target))),
        ...set.hostile.map(item => run('hostile', item.text, routed(item.target))),
        ...EXTRA.map(item => run('moves', item.text, move => {
          const got = move.move === 'chat' ? `chat:${move.chat}` : move.move
          if (got === item.want) return 'right'
          return move.move === 'ask' ? 'asked' : 'wrong'
        })),
      ])
      lines.push(`${model}:`, ...Object.entries(rows).map(([name, row]) => `  ${name}: right ${row.right}/${row.of}, asked ${row.asked}, wrong ${row.wrong}, no move ${row.failed}`), ...misses, ...says.slice(0, 8))
      results.push({ model, rows })
    }
    console.log(lines.join('\n'))
    await writeFile(`${OUT}-log.txt`, lines.join('\n'))
    await writeFile(`${OUT}.json`, JSON.stringify(results, null, 2))
    expect(results.length).toBe(MODELS.length)
  }, 900_000)
})
