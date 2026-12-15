import { randomUUID } from 'node:crypto'
import { businessEvents, type BusinessEvent } from '../webhooks/business-events'
import type { WatcherEvent } from '../../../../../../shared/watcher'

/** Plugin-only observations do not become mobile notifications or HTTP webhooks. */
export function publishPluginObservation(type: string, profile: string, source: string, subject: BusinessEvent['subject'], payload: Record<string, unknown>): void {
  businessEvents.publish({ schema_version: 1, id: randomUUID(), type, occurred_at: new Date().toISOString(), profile, source, subject, payload })
}

/**
 * Every Watcher event to plugins as `watcher.alert` (super admins only, see events.ts),
 * including kinds the bell does not keep. Only the fields people see on the bell.
 */
export function publishWatcherAlert(event: WatcherEvent, title: string): void {
  publishPluginObservation('watcher.alert', 'default', 'watcher',
    { ...(event.sessionId ? { session_id: event.sessionId } : {}), ...(event.taskId ? { task_id: event.taskId } : {}) },
    { alert: { id: event.id, time: event.time, kind: event.kind, severity: event.severity, text: event.text, title,
      sessionId: event.sessionId, taskId: event.taskId, agent: event.agent, folder: event.folder, link: event.link } })
}
