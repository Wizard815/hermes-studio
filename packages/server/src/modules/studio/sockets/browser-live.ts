import type { Server, Socket } from 'socket.io'
import { authenticateUserToken } from '../public/auth'
import { mayUse } from '../services/access/socket-access'
import type { BrowserScreencast } from '../services/browser-live/screencast'

/**
 * `/browser-live`: the browser panel's live view. A panel sends `watch` with
 * its active tab and gets `frame` events ({ tabId, data: JPEG bytes, width,
 * height, scrollX, scrollY }) while the page changes, and `ended` ({ tabId })
 * when the stream stops without being asked (tab closed, browser restarted).
 * Same access as the
 * panel's REST routes: a signed-in user with the browser permission.
 *
 * Frames are volatile (dropped when the socket is still busy with the last
 * one, so a slow link gets fewer frames rather than a growing delay) and not
 * deflated (JPEG does not compress).
 */
export function registerBrowserLiveSocket(io: Server, screencast: () => BrowserScreencast | null): void {
  const namespace = io.of('/browser-live')
  namespace.use((socket, next) => {
    void authenticateUserToken(String(socket.handshake.auth?.token || ''))
      .then(user => {
        if (!user || !mayUse(user, 'agents.browser')) return next(new Error('Unauthorized'))
        socket.data.user = user
        next()
      })
      .catch(() => next(new Error('Unauthorized')))
  })

  namespace.on('connection', (socket: Socket) => {
    let stop: (() => void) | null = null
    let generation = 0
    const unwatch = () => {
      generation += 1
      stop?.()
      stop = null
    }

    socket.on('watch', async (payload: unknown, ack?: (reply: { ok: boolean; error?: string }) => void) => {
      unwatch()
      const mine = generation
      const tabId = typeof (payload as { tabId?: unknown })?.tabId === 'string' ? (payload as { tabId: string }).tabId : ''
      const cast = screencast()
      if (!tabId || tabId.length > 100 || !cast) {
        ack?.({ ok: false, error: cast ? 'tabId is required' : 'The browser is not running' })
        return
      }
      try {
        const release = await cast.watch(tabId, frame => {
          socket.compress(false).volatile.emit('frame', frame)
        }, () => {
          if (mine !== generation) return
          stop = null
          socket.emit('ended', { tabId })
        })
        // Another watch or a disconnect came in while this one started.
        if (mine !== generation || socket.disconnected) release()
        else stop = release
        ack?.({ ok: true })
      } catch (error) {
        ack?.({ ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    })
    socket.on('unwatch', unwatch)
    socket.on('disconnect', unwatch)
  })
}
