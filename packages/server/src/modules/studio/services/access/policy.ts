import type { Permission } from './permissions'

/**
 * Which routes a limited account may call, and with which permission (docs/accounts.md). First
 * match wins. A route that is not listed is for super administrators only, so a new route starts
 * closed: add it here to open it.
 */
export type Access = Permission | 'open' | 'admin'
type Rule = [methods: string, path: string, access: Access]

const R = 'GET'
const W = 'POST PUT PATCH DELETE'
const ANY = `${R} ${W}`

// `:x` is one path segment; a trailing `**` is anything below (or the path itself).
const RULES: Rule[] = [
  // Account and appearance
  [ANY, '/api/auth/users/**', 'admin'],
  [ANY, '/api/auth/locked-ips', 'admin'],
  [ANY, '/api/auth/**', 'open'],
  [R, '/api/access/me', 'open'],
  [ANY, '/api/theme/**', 'open'],
  [ANY, '/api/navigation', 'open'],
  [R, '/api/studio/announcements', 'open'],
  [R, '/api/openapi.json', 'open'],
  [R, '/api/studio/petdex/**', 'open'],
  [ANY, '/api/studio/pets/**', 'open'],
  [ANY, '/api/studio/push/registration', 'open'],
  [ANY, '/api/studio/live-activities/registration', 'open'],

  // Chats. Every route naming a chat is also checked for its owner (chat-access.ts).
  [W, '/api/studio/session-categories/**', 'admin'],
  [R, '/api/studio/session-categories', 'open'],
  [W, '/api/studio/sessions/cleanup/**', 'admin'],
  ['POST', '/api/studio/sessions/batch-delete', 'chat.delete'],
  [ANY, '/api/studio/sessions/:id/shares/**', 'chat.share'],
  ['POST', '/api/studio/session-shares/claim', 'open'],
  ['POST', '/api/studio/session-shares/check', 'open'],
  [R, '/api/studio/session-shares/access', 'open'],
  [ANY, '/api/studio/sessions/:id/workspace-file/**', 'workspace.files'],
  [R, '/api/studio/sessions/:id/workspace-files/**', 'workspace.files'],
  [R, '/api/studio/sessions/:id/workspace-run-changes/**', 'workspace.files'],
  [R, '/api/studio/sessions/:id/share-workspaces', 'workspace.files'],
  ['POST', '/api/studio/sessions/:id/workspace', 'workspace.files'],
  [ANY, '/api/studio/workspace/**', 'workspace.files'],
  [R, '/api/studio/sessions/:id/export', 'chat.export'],
  ['POST', '/api/studio/sessions/:id/share-voice/:action', 'chat.voice'],
  ['POST', '/api/studio/sessions/:id/messages/batch-delete', 'chat.delete'],
  ['DELETE', '/api/studio/sessions/:id', 'chat.delete'],
  [R, '/api/studio/sessions/**', 'open'],
  ['POST', '/api/studio/sessions', 'open'],
  ['POST', '/api/studio/sessions/last-messages', 'open'],
  ['POST', '/api/studio/sessions/hermes/:id/import', 'open'],
  ...['stop', 'rename', 'archive', 'unarchive', 'push-enabled', 'permission-mode', 'pin', 'category', 'nest', 'model', 'reasoning-effort']
    .map((action): Rule => ['POST', `/api/studio/sessions/:id/${action}`, 'open']),
  ['PUT', '/api/studio/sessions/:id/share-context-length', 'open'],
  ['PATCH', '/api/studio/sessions/:id/tasks/:task/status', 'open'],
  [R, '/api/studio/search/sessions', 'open'],
  [R, '/api/studio/session-tasks', 'open'],
  [R, '/api/studio/usage/**', 'open'],
  ['POST', '/api/studio/task-plans/update', 'open'],
  ['POST', '/api/studio/session-tasks/:action', 'open'],
  ['POST', '/api/studio/clarifications/request', 'open'],
  ['POST', '/api/studio/chat-run/runs', 'open'],
  ['POST', '/api/studio/mobile-calendar/request', 'open'],
  ['POST', '/api/studio/mobile-location/request', 'open'],
  ['POST', '/api/studio/mobile-health/request', 'open'],
  [ANY, '/api/studio/chat-tools/chats/:id', 'open'],
  [ANY, '/api/studio/chat-notes/**', 'open'],
  [ANY, '/api/studio/chat-prs/**', 'open'],
  ['POST', '/api/studio/chats/messages/:action', 'open'],
  [ANY, '/api/studio/chat-board/**', 'open'],
  ['POST', '/api/studio/context/:action', 'open'],
  ['PUT', '/api/studio/run-limits/chats/:id', 'chat.run_limits'],
  ['POST', '/api/studio/run-limits/chats/:id/continue', 'chat.run_limits'],
  ['POST', '/api/studio/run-limits/chats/:id/stop', 'open'],
  [R, '/api/studio/run-limits/**', 'open'],
  [R, '/api/studio/tool-load/**', 'open'],
  ['POST', '/api/studio/tool-load/chats/:id/dismiss', 'open'],
  [R, '/api/studio/bash-help', 'open'],
  [ANY, '/api/studio/uploads', 'chat.files'],
  [ANY, '/api/studio/app-uploads/**', 'chat.files'],
  // Without workspace.files only uploads can be downloaded (controllers/download.ts).
  [R, '/api/studio/files/download', 'open'],
  [R, '/api/studio/files/**', 'workspace.files'],
  [ANY, '/api/studio/media/**', 'chat.images'],

  // Voice: use it with chat.voice; its providers and keys belong to the profile's models.
  ['PUT DELETE', '/api/studio/stt/settings/**', 'workspace.models'],
  ['PUT DELETE', '/api/studio/tts/settings/**', 'workspace.models'],
  ['POST', '/api/studio/stt/local-model/download', 'admin'],
  ['POST', '/api/voice/providers/probe', 'workspace.models'],
  [ANY, '/api/studio/stt/**', 'chat.voice'],
  [ANY, '/api/studio/tts/**', 'chat.voice'],
  ['POST', '/api/tts/proxy/audio/speech', 'chat.voice'],
  ['POST', '/api/studio/tts', 'chat.voice'],
  ['POST', '/api/studio/voice/proxy/**', 'chat.voice'],

  // Agents
  [R, '/api/agents/availability', 'open'],
  [R, '/api/studio/agents', 'open'],
  [R, '/api/studio/agents/:id/models', 'open'],
  [R, '/api/coding-agents', 'open'],
  [R, '/api/coding-agents/models', 'open'],
  [R, '/api/coding-agents/dsh/session-presets', 'agents.coding'],
  [R, '/api/coding-agents/cleanroom/sessions/:id', 'agents.coding'],
  ['POST', '/api/coding-agents/:id/launch/prepare', 'agents.coding'],
  ['POST', '/api/coding-agents/:id/runs', 'agents.coding'],
  ['POST', '/api/coding-agents/runs/:id/input', 'agents.coding'],
  ['DELETE', '/api/coding-agents/runs/:id', 'agents.coding'],
  [ANY, '/api/studio/person/**', 'agents.ekko'],
  ['PUT DELETE', '/api/studio/jev/settings', 'admin'],
  ['POST', '/api/studio/jev/test', 'admin'],
  [ANY, '/api/studio/jev/**', 'open'],
  [ANY, '/api/studio/browser/**', 'agents.browser'],
  ['POST', '/api/studio/desktop-browser/request', 'agents.browser'],
  // The sandbox a limited account's commands run in; controllers/sandbox.ts keeps it to its own.
  ['POST', '/api/studio/sandbox/tool/:action', 'open'],
  [ANY, '/api/studio/workflows/**', 'agents.workflows'],
  [ANY, '/api/hermes/jobs/**', 'agents.jobs'],
  [R, '/api/cron-history/**', 'agents.jobs'],
  [ANY, '/api/hermes/kanban/**', 'agents.kanban'],
  [ANY, '/api/studio/group-chat/rooms/:id/workspace-file/**', 'workspace.files'],
  [R, '/api/studio/group-chat/rooms/:id/workspace-files/**', 'workspace.files'],
  ['PUT', '/api/studio/group-chat/rooms/:id/workspace', 'workspace.files'],
  [ANY, '/api/studio/group-chat/rooms/:id/agent-link-requests/**', 'admin'],
  [ANY, '/api/studio/group-chat/rooms/:id/agent-connectors/**', 'admin'],
  [ANY, '/api/studio/group-chat/remote-workspace/**', 'admin'],
  [ANY, '/api/studio/group-chat/**', 'agents.group_chat'],
  // Pondering Orb's own account: send work, follow it, and answer approvals. The rest of Orb and
  // Agent work (Studio's key for Orb, settings, the digest, reporting or removing work) stays closed.
  ['GET POST', '/api/studio/orb/work', 'agents.work'],
  [R, '/api/studio/agent-work', 'agents.work'],
  [R, '/api/studio/agent-work/summary', 'agents.work'],
  ['POST', '/api/studio/agent-work/:id/approve', 'agents.work'],
  ['POST', '/api/studio/agent-work/:id/reject', 'agents.work'],
  // Studio plugins: the page needs their list and scripts; running one is a permission.
  ...['page-bundle', 'invoke', 'api', 'storage', 'browser']
    .map((call): Rule => ['POST', `/api/studio/plugins/:id/${call}`, 'agents.plugins']),
  [R, '/api/studio/plugins', 'open'],
  [R, '/api/studio/plugins/page-scripts', 'open'],
  [R, '/api/studio/plugins/events', 'open'],
  [R, '/api/studio/plugins/:id/client', 'open'],

  // Workspace
  // A share link is public: anyone who has it can open the page.
  ['POST', '/api/studio/artifacts/:id/share', 'chat.share'],
  [ANY, '/api/studio/artifacts/**', 'workspace.artifacts'],
  [ANY, '/api/studio/agent-keys/**', 'workspace.keys'],
  [ANY, '/api/hermes/memory', 'workspace.memory'],
  [R, '/api/hermes/journey', 'open'],
  [ANY, '/api/hermes/write-gate/**', 'workspace.skills'],
  ['PUT', '/api/hermes/skills/external-dirs', 'admin'],
  [R, '/api/hermes/skills/**', 'open'],
  [W, '/api/hermes/skills/**', 'workspace.skills'],
  [R, '/api/hermes/bundles', 'open'],
  [W, '/api/hermes/bundles/**', 'workspace.skills'],
  [R, '/api/studio/ui-skills', 'open'],
  [R, '/api/studio/homelab-skills', 'open'],
  [R, '/api/hermes/plugins/**', 'open'],
  [R, '/api/hermes/mcp/chat-tools', 'open'],

  // Models and providers of the account's own profiles
  [R, '/api/hermes/available-models', 'open'],
  [R, '/api/hermes/config/models', 'open'],
  [R, '/api/hermes/model-context/**', 'open'],
  [ANY, '/api/hermes/provider-models/**', 'workspace.models'],
  [W, '/api/hermes/config/model', 'workspace.models'],
  [W, '/api/hermes/model-alias', 'workspace.models'],
  [W, '/api/hermes/model-visibility', 'workspace.models'],
  [W, '/api/hermes/custom-model', 'workspace.models'],
  [W, '/api/hermes/model-context/**', 'workspace.models'],
  [ANY, '/api/hermes/model-key-pools/**', 'workspace.models'],
  [ANY, '/api/hermes/config/providers/**', 'workspace.models'],
  [ANY, '/api/hermes/config/auxiliary-models', 'workspace.models'],
  [ANY, '/api/hermes/config/delegation-model', 'workspace.models'],
  [ANY, '/api/hermes/config/fallback-providers', 'workspace.models'],
  [ANY, '/api/hermes/config/moa', 'workspace.models'],
  [ANY, '/api/hermes/auth/**', 'workspace.models'],

  // Settings. controllers/config.ts keeps limited accounts to a few sections.
  [ANY, '/api/hermes/config/credentials/**', 'settings.channels'],
  [ANY, '/api/hermes/weixin/**', 'settings.channels'],
  [ANY, '/api/social-messages/**', 'settings.channels'],
  [R, '/api/hermes/config', 'open'],
  ['PUT', '/api/hermes/config', 'settings.profile'],
  [R, '/api/app/profiles', 'open'],
  [R, '/api/hermes/profiles', 'open'],
  [R, '/api/hermes/profiles/runtime-statuses', 'open'],
  [R, '/api/hermes/profiles/:name', 'open'],
  [R, '/api/hermes/profiles/:name/runtime-status', 'open'],
  ['PUT DELETE', '/api/hermes/profiles/:name/avatar', 'settings.profile'],
  [ANY, '/api/studio/models/api-keys/**', 'settings.api_keys'],
  [ANY, '/api/studio/models/cloud-link', 'settings.api_keys'],
  [R, '/api/ekko-studio/models/v1/models', 'open'],
  ['POST', '/api/ekko-studio/models/**', 'open'],
]

const compiled = RULES.map(([methods, path, access]) => ({
  methods: new Set(methods.split(' ')),
  pattern: new RegExp(`^${path
    .replace(/[.]/g, '\\.')
    .replace(/\/\*\*$/, '(?:/.*)?')
    .replace(/:[a-z]+/g, '[^/]+')}$`),
  access,
}))

/** What the route needs from a limited account; `admin` for everything not listed. */
export function routeAccess(method: string, path: string): Access {
  // The router ignores case and one trailing slash.
  const clean = path.toLowerCase().replace(/(.)\/$/, '$1')
  const verb = method.toUpperCase() === 'HEAD' ? 'GET' : method.toUpperCase()
  return compiled.find(rule => rule.methods.has(verb) && rule.pattern.test(clean))?.access ?? 'admin'
}
