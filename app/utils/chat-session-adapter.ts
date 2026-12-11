import type {
  ChatAdapter,
  ChatConnectionStatus,
  ChatMessagePage,
  ChatSubscriptionHandlers,
} from '../types/chat'
import type { ChatServerFrame } from '#shared/types/chat'

/** Backoff between reconnect attempts; the last value repeats. */
export const CHAT_RECONNECT_DELAYS_MS = [1_000, 2_000, 5_000, 10_000] as const

/**
 * Narrow fetch surface so the adapter can be tested without Nuxt's `$fetch`.
 * Responses are `unknown` because they cross the network.
 */
export type SessionChatFetcher = (
  path: string,
  options?: {
    method?: 'GET' | 'POST'
    query?: { after?: number, before?: number }
    body?: { plainTextBody: string }
  }
) => Promise<unknown>

export type SessionChatAdapterOptions = {
  fetchImpl?: SessionChatFetcher
  createSocket?: (url: string) => WebSocket
  /** Origin used to build the socket URL; defaults to the current page. */
  origin?: string
}

type SocketFactory = (url: string) => WebSocket

type HubSubscriber = {
  threadId: number
  handlers: ChatSubscriptionHandlers
}

type SocketHub = {
  url: string
  createSocket: SocketFactory
  subscribers: Set<HubSubscriber>
  observers: Set<(frame: ChatServerFrame) => void>
  socket?: WebSocket
  timer?: ReturnType<typeof setTimeout>
  attempts: number
  openedBefore: boolean
  ready: boolean
  readyFrame?: Extract<ChatServerFrame, { type: 'ready' }>
  status: ChatConnectionStatus
}

const browserSocket: SocketFactory = (url) => new WebSocket(url)

// The server gives each signed-in user one socket, not one per thread, so every
// mounted thread shares the connection opened by whichever subscribed first.
const hubsByTransport = new WeakMap<SocketFactory, Map<string, SocketHub>>()
// `null` = not yet reported. Sockets opened before the first report already use
// the current session cookie, so that first report must not reconnect them.
let sessionAccount: string | undefined | null = null

/** Reauthenticate retained chat subscriptions when the app's identity changes. */
export function setSessionChatAccount(userId: string | undefined, createSocket: SocketFactory = browserSocket) {
  if (createSocket === browserSocket) {
    const previous = sessionAccount
    sessionAccount = userId
    if (previous === null || previous === userId) return
  }
  for (const hub of hubsByTransport.get(createSocket)?.values() ?? []) {
    if (hub.timer !== undefined) clearTimeout(hub.timer)
    hub.timer = undefined
    const socket = hub.socket
    hub.socket = undefined
    socket?.close()
    hub.ready = false
    hub.readyFrame = undefined
    hub.attempts = 0
    setStatus(hub, 'offline')
    if (userId && (hub.subscribers.size || hub.observers.size)) connect(hub)
  }
}

function socketUrl(origin: string) {
  const url = new URL('/api/chat/ws', origin)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.toString()
}

function parseFrame(data: unknown): ChatServerFrame | null {
  if (typeof data !== 'string') return null
  try {
    const frame = JSON.parse(data) as ChatServerFrame
    return frame && typeof frame === 'object' && 'type' in frame ? frame : null
  } catch {
    return null
  }
}

function hubFor(url: string, createSocket: SocketFactory) {
  let hubs = hubsByTransport.get(createSocket)
  if (!hubs) {
    hubs = new Map()
    hubsByTransport.set(createSocket, hubs)
  }

  let hub = hubs.get(url)
  if (!hub) {
    hub = {
      url,
      createSocket,
      subscribers: new Set(),
      observers: new Set(),
      attempts: 0,
      openedBefore: false,
      ready: false,
      status: 'offline',
    }
    hubs.set(url, hub)
  }
  return hub
}

function sendToSubscribers(hub: SocketHub, frame: ChatServerFrame) {
  for (const observer of hub.observers) observer(frame)
  if (frame.type === 'ready') {
    hub.ready = true
    hub.readyFrame = frame
    for (const subscriber of hub.subscribers) void subscriber.handlers.onResync?.()
  }
  if (frame.type !== 'message.created') return

  for (const subscriber of hub.subscribers) {
    if (frame.message.threadId === subscriber.threadId) {
      subscriber.handlers.onMessage(frame.message)
    }
  }
}

function setStatus(hub: SocketHub, status: ChatConnectionStatus) {
  hub.status = status
  for (const subscriber of hub.subscribers) {
    subscriber.handlers.onStatusChange?.(status)
  }
}

function connect(hub: SocketHub) {
  hub.ready = false
  setStatus(hub, hub.openedBefore ? 'reconnecting' : 'connecting')

  const socket = hub.createSocket(hub.url)
  hub.socket = socket

  socket.addEventListener('open', () => {
    if (socket !== hub.socket) return
    hub.openedBefore = true
    hub.attempts = 0
    setStatus(hub, 'live')
  })

  socket.addEventListener('message', (event) => {
    if (socket !== hub.socket) return
    const frame = parseFrame(event.data)
    if (!frame) return

    if (frame.type === 'ping') {
      socket.send(JSON.stringify({ type: 'pong' }))
      return
    }

    sendToSubscribers(hub, frame)
  })

  socket.addEventListener('error', () => {
    if (socket !== hub.socket) return
    // A close normally follows; closing here guarantees we reach the retry path
    // when a transport only reports the error.
    socket.close()
  })

  socket.addEventListener('close', () => {
    if (socket !== hub.socket) return
    hub.ready = false
    scheduleReconnect(hub)
  })
}

function scheduleReconnect(hub: SocketHub) {
  if (hub.timer !== undefined) return

  const delay =
    CHAT_RECONNECT_DELAYS_MS[Math.min(hub.attempts, CHAT_RECONNECT_DELAYS_MS.length - 1)] ?? 1_000
  hub.attempts += 1
  setStatus(hub, 'reconnecting')
  hub.timer = setTimeout(() => {
    hub.timer = undefined
    connect(hub)
  }, delay)
}

function releaseHub(hub: SocketHub, createSocket: SocketFactory) {
  if (hub.subscribers.size > 0 || hub.observers.size > 0) return

  if (hub.timer !== undefined) clearTimeout(hub.timer)
  hub.timer = undefined
  const socket = hub.socket
  hub.socket = undefined
  socket?.close()
  hubsByTransport.get(createSocket)?.delete(hub.url)
}

export function subscribeSessionChatEvents(
  observer: (frame: ChatServerFrame) => void,
  options: SessionChatAdapterOptions = {},
) {
  const createSocket = options.createSocket ?? browserSocket
  const url = socketUrl(options.origin ?? (typeof window === 'undefined' ? 'http://localhost:3000' : window.location.origin))
  const hub = hubFor(url, createSocket)
  hub.observers.add(observer)
  if (hub.readyFrame && hub.ready) observer(hub.readyFrame)
  if (!hub.socket && hub.timer === undefined) connect(hub)
  return () => {
    hub.observers.delete(observer)
    releaseHub(hub, createSocket)
  }
}

/**
 * Chat adapter for ITS pages: the session cookie authenticates both the HTTP
 * calls and the WebSocket upgrade, so no token plumbing is needed here.
 *
 * The socket is server -> client only; sends stay on POST /messages and come
 * back over the socket, which the composable de-duplicates by id. A frame for a
 * different thread is dropped here, since the connection carries every thread
 * the signed-in user is a member of. Reconnects use a short capped backoff and
 * trigger a catch-up fetch for whatever was missed.
 */
export function createSessionChatAdapter(
  threadId: number,
  options: SessionChatAdapterOptions = {}
): ChatAdapter {
  // `$fetch` resolves typed routes when `experimental.typedPages` is enabled, which
  // makes its overload too deep to assign to this narrow signature. The runtime
  // contract (path + options) is the same.
  const fetcher: SessionChatFetcher =
    options.fetchImpl ?? ($fetch as unknown as SessionChatFetcher)
  const createSocket = options.createSocket ?? browserSocket
  const url = socketUrl(
    options.origin ??
      (typeof window === 'undefined' ? 'http://localhost:3000' : window.location.origin)
  )
  const messagesPath = `/api/chat/threads/${threadId}/messages`

  async function loadMessages(loadOptions: { after?: number, before?: number } = {}) {
    const { after, before } = loadOptions
    const query = after !== undefined ? { after } : before !== undefined ? { before } : undefined
    return (await fetcher(
      messagesPath,
      query ? { query } : undefined
    )) as ChatMessagePage
  }

  async function sendMessage(body: string) {
    return (await fetcher(messagesPath, {
      method: 'POST',
      body: { plainTextBody: body },
    })) as ChatMessagePage['messages'][number]
  }

  function subscribe(handlers: ChatSubscriptionHandlers) {
    const hub = hubFor(url, createSocket)
    const subscriber: HubSubscriber = { threadId, handlers }
    hub.subscribers.add(subscriber)

    if (!hub.socket && hub.timer === undefined) {
      connect(hub)
    } else {
      handlers.onStatusChange?.(hub.status)
      if (hub.ready) void handlers.onResync?.()
    }

    return () => {
      hub.subscribers.delete(subscriber)
      releaseHub(hub, createSocket)
    }
  }

  return { loadMessages, sendMessage, subscribe }
}
