import type { Permission } from './permissions'

/**
 * The parts of a profile's config.yaml a limited account may see and change (docs/accounts.md).
 * Everything else (terminal, approvals, mcp_servers, plugins, hooks…) decides what the agent can
 * reach, so it stays with administrators.
 */
const READ = ['display', 'agent', 'memory', 'compression', 'session_reset', 'privacy', 'approvals', 'cron', 'skills', 'tools', 'model', 'stt', 'tts', 'voice'] as const
const WRITE: Record<string, Permission> = {
  display: 'settings.profile',
  memory: 'settings.profile',
  session_reset: 'settings.profile',
  privacy: 'settings.profile',
  compression: 'settings.profile',
  model: 'workspace.models',
}
for (const platform of ['telegram', 'discord', 'slack', 'whatsapp', 'matrix', 'weixin', 'wecom', 'feishu', 'dingtalk', 'qqbot']) WRITE[platform] = 'settings.channels'

const SECRET = /key|token|secret|password|passwd|credential|authorization|headers|env|proxy|url/i

function withoutSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutSecrets)
  if (!value || typeof value !== 'object') return value
  // Numbers and switches (max_tokens) are settings, not secrets.
  return Object.fromEntries(Object.entries(value).map(([key, item]) =>
    [key, SECRET.test(key) && typeof item !== 'number' && typeof item !== 'boolean' && item ? '' : withoutSecrets(item)]))
}

/** The answer of GET /api/hermes/config, cut to what a limited account may see. */
export function limitedConfigView(config: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.keys(config).filter(key => (READ as readonly string[]).includes(key)).map(key => [key, withoutSecrets(config[key])]))
}

export function mayWriteConfigSection(permissions: Set<Permission>, section: unknown): boolean {
  const needed = typeof section === 'string' && Object.hasOwn(WRITE, section) ? WRITE[section] : undefined
  return !!needed && permissions.has(needed)
}
