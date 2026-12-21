import { join } from 'node:path'
import { getWebUiHome } from '../modules/studio/public/config'
import { ArtifactsFile, closeArtifacts, configureArtifacts } from '../modules/studio/services/studio-artifacts'
import { getWidgets } from '../modules/studio/services/widgets'
import { House } from '../modules/studio/services/widgets/house'
import { chatRunDeps } from '../modules/studio/services/chat-messages/service'
import { chatNotes } from '../modules/studio/services/chat-notes/service'
import { logger } from '../modules/studio/public/logging'

/** A chat turn from notes can take a while (the model edits and checks). */
const NOTES_TURN_MS = 15 * 60_000

/**
 * Artifacts (docs/artifacts.md): artifacts.json under HERMES_WEB_UI_HOME,
 * house feeds from STUDIO_WIDGET_FEEDS (the same ones widgets read), and
 * Add to phone through the widgets service.
 */
export function startArtifacts(): { close: () => void } {
  const house = new House()
  configureArtifacts({
    file: new ArtifactsFile(join(getWebUiHome(), 'artifacts.json')),
    feeds: () => house.feedNames(),
    feed: name => house.feed(name),
    catalog: () => house.catalog(),
    addWidget: (userId, draft) => getWidgets().create(userId, draft),
    chatBusy: chat => chatRunDeps().busy(chat),
    ownsChat: (chat, caller) => {
      try {
        const row = chatNotes().chat(chat, caller as any)
        return String(row.studio_user_id ?? row.user_id ?? caller?.id ?? '') === String(caller?.id ?? '')
      } catch { return false }
    },
    sendToChat: async ({ chat, text, display, caller }) => {
      const deps = chatRunDeps()
      const row = deps.getSession(chat)
      if (!row) throw Object.assign(new Error('That chat is gone. Pick another one.'), { status: 404 })
      // Started, not waited for: the page shows each note as Sent until the chat answers on it.
      void deps.run({ sessionId: chat, profile: row.profile || 'default', input: text, display, timeoutMs: NOTES_TURN_MS, caller })
        .then(result => { if (!result.ok) logger.warn({ chat, error: result.error }, 'Artifact notes: the chat turn failed') })
        .catch(error => logger.warn({ err: error, chat }, 'Artifact notes could not be sent to the chat'))
    },
  })
  return { close: closeArtifacts }
}
