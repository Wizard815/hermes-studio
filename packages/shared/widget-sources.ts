/**
 * What each house source offers a widget (docs/widgets.md): so the model that
 * writes a layout knows the real fields of Argos, the scheduler and the rest,
 * and builds from the source the person names. Shown to the model as data.
 */

export interface SourcePreset {
  /** What the source is, for the model. */
  about: string
  /** The paths that matter, with what they mean. */
  fields: string[]
  /** A small answer in the source's real shape, used when it can't be read. */
  sample: unknown
}

/** Known apps, keyed by preset name; a feed picks one with `preset`, or by its address. */
export const SOURCE_PRESETS: Record<string, SourcePreset> = {
  'argos-overview': {
    about: 'Argos, the house model server: its PCs and GPUs right now, the models it serves, requests and errors.',
    fields: [
      'pcs.N.name: a PC; pcs.N.gpus.M.name, .util (0-100 %), .mem_used_mb, .mem_total_mb, .temp_c, .power_w',
      'pcs.N.cpu.util, .mem_used_mb, .mem_total_mb',
      'engine.models: models loaded now; engine.models.N.id, .state, .busy (requests running), .size_gib; engine.models.length',
      'engine.queue: requests waiting (engine.queue.length); engine.loading.length',
      'last_hour.total, .errors, .output_tokens; period.total, .errors (last 24 h); period.models.N.model, .requests, .tg_avg (tokens/s)',
      'callers.N.name, .requests: who called Argos; problems.N.message, problems.length',
    ],
    sample: {
      pcs: [{ name: 'raidlab', gpus: [{ name: 'MI50 #1', util: 82, mem_used_mb: 26112, mem_total_mb: 32768, temp_c: 71, power_w: 190 }, { name: 'MI50 #2', util: 37, mem_used_mb: 14336, mem_total_mb: 32768, temp_c: 58, power_w: 120 }], cpu: { util: 21, mem_used_mb: 98304, mem_total_mb: 257024 } }],
      engine: { models: [{ id: 'gemma-4-26b-a4b', state: 'ready', busy: 2, size_gib: 16.2 }, { id: 'qwen3-embed-0.6b', state: 'ready', busy: 0, size_gib: 0.6 }], queue: [{ model: 'ministral-8b', waited_seconds: 4 }], loading: [] },
      last_hour: { total: 212, errors: 1, output_tokens: 48210 },
      period: { total: 1204, errors: 3, models: [{ model: 'gemma-4-26b-a4b', requests: 910, tg_avg: 41.5 }] },
      callers: [{ name: 'hermes-studio', requests: 640 }, { name: 'faith', requests: 311 }],
      problems: [],
    },
  },
  'argos-schedule': {
    about: 'The Argos scheduler: which models are loaded or loading, which app is using each one, what waits, and who called in the last minutes.',
    fields: [
      'models: loaded models; models.N.id, .state, .busy (requests running now), .apps (apps using it), .kept (kept loaded), .cards (GPUs); models.length',
      'queue: waiting requests; queue.N.model, .waited_seconds; queue.length',
      'loading: models being loaded; loading.N.model, .seconds; loading.length',
      'recent: calls in the last minutes; recent.N.who (app), .model, .calls; recent.length',
      'serving: true when Argos is taking requests; connected: false when the engine is down',
    ],
    sample: {
      connected: true, serving: true,
      models: [{ id: 'gemma-4-26b-a4b', state: 'ready', busy: 2, apps: ['faith', 'hermes-studio'], kept: true, cards: [0] }, { id: 'qwen3-embed-0.6b', state: 'ready', busy: 0, apps: [], kept: true, cards: [1] }],
      queue: [{ model: 'ministral-8b', position: 1, waited_seconds: 4 }],
      loading: [{ model: 'ministral-8b', seconds: 6 }],
      recent: [{ who: 'faith', model: 'gemma-4-26b-a4b', calls: 14 }, { who: 'titan', model: 'gemma-4-26b-a4b', calls: 5 }],
    },
  },
}

/** The preset a feed's address points at, when it names none. */
export function presetFor(url: string, preset?: string): string | undefined {
  if (preset && SOURCE_PRESETS[preset]) return preset
  if (/\/api\/overview(?:\?|$)/.test(url)) return 'argos-overview'
  if (/\/api\/schedule\/status(?:\?|$)/.test(url)) return 'argos-schedule'
  return undefined
}

/**
 * A short list of `path = example` lines for any JSON, so the model sees the
 * real field names. Arrays show their length and their first item; text is cut.
 */
export function shapeOf(data: unknown, max = 40): string[] {
  const out: string[] = []
  const walk = (value: unknown, path: string, depth: number) => {
    if (out.length >= max || depth > 6) return
    if (Array.isArray(value)) {
      out.push(`${path}.length = ${value.length}`)
      if (value.length) walk(value[0], `${path}.0`, depth + 1)
      return
    }
    if (value && typeof value === 'object') {
      for (const [key, inner] of Object.entries(value).slice(0, 16)) {
        if (!/^[A-Za-z0-9_-]{1,40}$/.test(key)) continue
        walk(inner, path ? `${path}.${key}` : key, depth + 1)
      }
      return
    }
    const shown = typeof value === 'string' ? JSON.stringify(value.replace(/[\u0000-\u001f]/g, ' ').slice(0, 30)) : String(value)
    if (path) out.push(`${path} = ${shown}`)
  }
  walk(data, '', 0)
  return out.slice(0, max)
}

/** One source as the model is shown it. */
export interface SourceInfo { name: string; about: string; fields: string[]; shape: string[] }
