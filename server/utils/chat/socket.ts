import type { Hooks, Peer } from 'crossws'
import { eq, max } from 'drizzle-orm'
import { auth } from '~~/server/utils/auth'
import { chatThreadMembers, chatThreadMessages } from '~~/server/db/schema'
import { db } from '~~/server/utils/db'
import {
  sendFrame,
  startHeartbeat,
  stopHeartbeat,
  subscribePeer,
  touchPeer,
  unsubscribePeer,
} from './ws'

export const chatSocketHooks: Partial<Hooks> = {
  async upgrade(request) {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return new Response(null, { status: 401 })
    }

    const threadIds = db
      .select({ threadId: chatThreadMembers.threadId })
      .from(chatThreadMembers)
      .where(eq(chatThreadMembers.userId, session.user.id))
      .all()
      .map(row => row.threadId)

    Object.assign(request.context, { userId: session.user.id, threadIds })
  },

  open(peer) {
    const { userId, threadIds } = peer.context
    if (typeof userId !== 'string' || !Array.isArray(threadIds)) {
      peer.close(4400, 'Missing session')
      return
    }

    subscribePeer(userId, threadIds as number[], peer)
    // A reconnect starts a new live window; REST catch-up must never alert.
    const cursor = db.select({ id: max(chatThreadMessages.id) }).from(chatThreadMessages).get()
    sendFrame(peer, { type: 'ready', messageCursor: cursor?.id ?? 0 })
    startHeartbeat(peer)
  },

  message(peer, message) {
    touchPeer(peer)

    let frame: { type?: string } | undefined
    try {
      frame = message.json<{ type?: string }>()
    } catch {
      // Ignore frames that are not JSON; the peer stays connected.
      return
    }

    if (frame?.type === 'ping') {
      sendFrame(peer, { type: 'pong' })
    }
  },

  close(peer) {
    release(peer)
  },

  error(peer) {
    release(peer)
  },
}

function release(peer: Peer) {
  unsubscribePeer(peer)
  stopHeartbeat(peer)
}
