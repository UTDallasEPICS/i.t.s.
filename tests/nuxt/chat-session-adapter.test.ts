// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionChatFetcher } from '../../app/utils/chat-session-adapter'
import { createSessionChatAdapter, setSessionChatAccount, subscribeSessionChatEvents } from '../../app/utils/chat-session-adapter'
import type { ChatMessagePage, ChatSubscriptionHandlers } from '../../app/types/chat'
import { useChatThread } from '../../app/composables/useChatThread'

class FakeSocket {
  private listeners = new Map<string, Set<(event: never) => void>>()
  closed = false
  sent: string[] = []

  constructor(readonly url: string) {}

  send(data: string) {
    this.sent.push(data)
  }

  addEventListener(type: string, listener: (event: never) => void) {
    const listeners = this.listeners.get(type) ?? new Set()
    listeners.add(listener)
    this.listeners.set(type, listeners)
  }

  emit(type: string, event: unknown = {}) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event as never)
    }
  }

  open() {
    this.emit('open')
  }

  close() {
    this.closed = true
    this.emit('close')
  }

  receive(frame: unknown) {
    this.emit('message', { data: JSON.stringify(frame) })
  }
}

const emptyPage: ChatMessagePage = { messages: [], metadata: { hasMore: false } }

function socketFactory() {
  const sockets: FakeSocket[] = []
  return {
    sockets,
    createSocket: (url: string) => {
      const socket = new FakeSocket(url)
      sockets.push(socket)
      return socket as unknown as WebSocket
    },
  }
}

function handlers(): Required<ChatSubscriptionHandlers> {
  return { onMessage: vi.fn(), onStatusChange: vi.fn(), onResync: vi.fn() }
}

function message(id: number, threadId: number) {
  return {
    id,
    threadId,
    userId: 'a',
    plainTextBody: `message ${id}`,
    createdAt: '2026-10-23T12:00:00.000Z',
  }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('createSessionChatAdapter', () => {
  it('delivers cached readiness to late observers and replaces it after reconnect', () => {
    const { sockets, createSocket } = socketFactory()
    const stop = createSessionChatAdapter(7, { createSocket }).subscribe!(handlers())
    sockets[0]!.receive({ type: 'ready', messageCursor: 10 })
    const late = vi.fn()
    const stopLate = subscribeSessionChatEvents(late, { createSocket })
    expect(late).toHaveBeenCalledExactlyOnceWith({ type: 'ready', messageCursor: 10 })
    sockets[0]!.close()
    const during = vi.fn()
    const stopDuring = subscribeSessionChatEvents(during, { createSocket })
    expect(during).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1_000)
    sockets[1]!.receive({ type: 'ready', messageCursor: 20 })
    expect(late).toHaveBeenLastCalledWith({ type: 'ready', messageCursor: 20 })
    expect(during).toHaveBeenCalledExactlyOnceWith({ type: 'ready', messageCursor: 20 })
    stop(); stopLate(); stopDuring()
  })
  it('reauthenticates retained chat subscribers on account switches and rejects old socket frames', () => {
    const { sockets, createSocket } = socketFactory()
    const subscriber = handlers()
    const stopThread = createSessionChatAdapter(7, { createSocket }).subscribe!(subscriber)
    const events = vi.fn()
    const stopA = subscribeSessionChatEvents(events, { createSocket })
    sockets[0]!.receive({ type: 'ready', messageCursor: 10 })
    stopA()
    setSessionChatAccount('B', createSocket)
    expect(sockets[0]!.closed).toBe(true)
    expect(sockets).toHaveLength(2)
    const b = vi.fn()
    const stopB = subscribeSessionChatEvents(b, { createSocket })
    expect(b).not.toHaveBeenCalled()
    sockets[0]!.receive({ type: 'message.created', message: message(11, 7) })
    expect(subscriber.onMessage).not.toHaveBeenCalled()
    sockets[1]!.receive({ type: 'ready', messageCursor: 20 })
    sockets[1]!.receive({ type: 'message.created', message: message(21, 7) })
    expect(b).toHaveBeenCalledTimes(2)
    setSessionChatAccount(undefined, createSocket)
    expect(sockets[1]!.closed).toBe(true)
    vi.advanceTimersByTime(20_000)
    expect(sockets).toHaveLength(2)
    stopB(); stopThread()
  })
  it.each(['before history', 'after history'])('reconciles initial server readiness %s without skipping an intervening live message', async (readyAt) => {
    const { sockets, createSocket } = socketFactory()
    let resolveHistory!: (value: ChatMessagePage) => void
    const fetcher = vi.fn<SessionChatFetcher>()
      .mockReturnValueOnce(new Promise<ChatMessagePage>((resolve) => { resolveHistory = resolve }))
      .mockResolvedValueOnce({ messages: [message(2, 7)], metadata: { hasMore: true } })
      .mockResolvedValueOnce({ messages: [message(3, 7)], metadata: { hasMore: false } })
    const stopInbox = subscribeSessionChatEvents(vi.fn(), { origin: 'https://its.example.com', createSocket })
    const thread = useChatThread(createSessionChatAdapter(7, { origin: 'https://its.example.com', createSocket, fetchImpl: fetcher }))
    const starting = thread.start()
    sockets[0]!.open()
    if (readyAt === 'before history') {
      sockets[0]!.receive({ type: 'ready' })
      sockets[0]!.receive({ type: 'message.created', message: message(3, 7) })
      expect(fetcher).toHaveBeenCalledTimes(1)
    }
    resolveHistory({ messages: [message(1, 7)], metadata: { hasMore: false } })
    await starting
    if (readyAt === 'after history') {
      expect(fetcher).toHaveBeenCalledTimes(1)
      sockets[0]!.receive({ type: 'ready' })
      sockets[0]!.receive({ type: 'message.created', message: message(3, 7) })
    }
    await vi.waitFor(() => expect(thread.messages.value.map(message => message.id)).toEqual([1, 2, 3]))
    expect(fetcher).toHaveBeenNthCalledWith(2, '/api/chat/threads/7/messages', { query: { after: 1 } })
    expect(fetcher).toHaveBeenNthCalledWith(3, '/api/chat/threads/7/messages', { query: { after: 2 } })
    expect(sockets).toHaveLength(1)
    thread.stop()
    stopInbox()
  })

  it('shares one socket between the inbox and thread, retaining it until both unsubscribe', () => {
    const { sockets, createSocket } = socketFactory()
    const observer = vi.fn()
    const stopInbox = subscribeSessionChatEvents(observer, { origin: 'https://its.example.com', createSocket })
    const subscription = handlers()
    const stopThread = createSessionChatAdapter(7, { origin: 'https://its.example.com', createSocket }).subscribe!(subscription)
    expect(sockets).toHaveLength(1)
    sockets[0]!.open()
    sockets[0]!.receive({ type: 'ready' })
    sockets[0]!.receive({ type: 'thread.created', thread: { id: 9 } })
    sockets[0]!.receive({ type: 'message.created', message: message(1, 7) })
    expect(observer).toHaveBeenCalledTimes(3)
    expect(subscription.onMessage).toHaveBeenCalledExactlyOnceWith(message(1, 7))
    stopThread()
    expect(sockets[0]!.closed).toBe(false)
    stopInbox()
    expect(sockets[0]!.closed).toBe(true)
  })
  it('loads history with an exclusive after cursor', async () => {
    const fetcher = vi.fn<SessionChatFetcher>(async () => emptyPage)
    const adapter = createSessionChatAdapter(7, { fetchImpl: fetcher })

    await adapter.loadMessages()
    await adapter.loadMessages({ after: 4 })

    expect(fetcher.mock.calls[0]).toEqual(['/api/chat/threads/7/messages', undefined])
    expect(fetcher.mock.calls[1]).toEqual(['/api/chat/threads/7/messages', { query: { after: 4 } }])
  })

  it('loads older history with an exclusive before cursor', async () => {
    const fetcher = vi.fn<SessionChatFetcher>(async () => emptyPage)
    const adapter = createSessionChatAdapter(7, { fetchImpl: fetcher })

    await adapter.loadMessages({ before: 9 })

    expect(fetcher).toHaveBeenCalledExactlyOnceWith('/api/chat/threads/7/messages', {
      query: { before: 9 },
    })
  })

  it('answers server pings so the heartbeat keeps the socket open', () => {
    const { sockets, createSocket } = socketFactory()
    const adapter = createSessionChatAdapter(7, {
      origin: 'https://its.example.com',
      createSocket,
    })
    const unsubscribe = adapter.subscribe?.(handlers())

    sockets[0]?.open()
    sockets[0]?.receive({ type: 'ping' })

    expect(sockets[0]?.sent).toEqual([JSON.stringify({ type: 'pong' })])
    unsubscribe?.()
  })

  it('posts only the message body, never the author', async () => {
    const fetcher = vi.fn<SessionChatFetcher>(async () => emptyPage)
    const adapter = createSessionChatAdapter(7, { fetchImpl: fetcher })

    await adapter.sendMessage('hello there')

    expect(fetcher).toHaveBeenCalledExactlyOnceWith('/api/chat/threads/7/messages', {
      method: 'POST',
      body: { plainTextBody: 'hello there' },
    })
  })

  it('connects to the secure session socket and reports progress', () => {
    const { sockets, createSocket } = socketFactory()
    const adapter = createSessionChatAdapter(7, {
      origin: 'https://its.example.com',
      createSocket,
    })
    const subscription = handlers()

    adapter.subscribe?.(subscription)

    expect(sockets[0]?.url).toBe('wss://its.example.com/api/chat/ws')
    expect(subscription.onStatusChange).toHaveBeenLastCalledWith('connecting')

    sockets[0]?.open()
    expect(subscription.onStatusChange).toHaveBeenLastCalledWith('live')

    adapter.subscribe?.(handlers())
  })

  it('forwards messages for its own thread and drops the rest of the session feed', () => {
    const { sockets, createSocket } = socketFactory()
    const adapter = createSessionChatAdapter(7, {
      origin: 'https://its.example.com',
      createSocket,
    })
    const subscription = handlers()

    adapter.subscribe?.(subscription)
    sockets[0]?.open()
    sockets[0]?.receive({ type: 'ready' })
    sockets[0]?.receive({ type: 'ping' })
    sockets[0]?.receive({ type: 'thread.created', thread: { id: 9 } })
    sockets[0]?.receive({ type: 'message.created', message: message(2, 8) })
    sockets[0]?.receive({ type: 'message.created', message: message(1, 7) })

    expect(subscription.onMessage).toHaveBeenCalledExactlyOnceWith(message(1, 7))
  })

  it('shares one socket across adapters and routes each thread its own frames', () => {
    const { sockets, createSocket } = socketFactory()
    const first = handlers()
    const second = handlers()

    createSessionChatAdapter(7, { origin: 'https://its.example.com', createSocket }).subscribe?.(first)
    createSessionChatAdapter(8, { origin: 'https://its.example.com', createSocket }).subscribe?.(second)

    expect(sockets).toHaveLength(1)

    sockets[0]?.open()
    sockets[0]?.receive({ type: 'message.created', message: message(1, 7) })
    sockets[0]?.receive({ type: 'message.created', message: message(2, 8) })

    expect(first.onMessage).toHaveBeenCalledExactlyOnceWith(message(1, 7))
    expect(second.onMessage).toHaveBeenCalledExactlyOnceWith(message(2, 8))
  })

  it('tells a late subscriber the connection is already live', () => {
    const { sockets, createSocket } = socketFactory()
    const unsubscribeFirst = createSessionChatAdapter(7, {
      origin: 'https://its.example.com',
      createSocket,
    }).subscribe?.(handlers())

    sockets[0]?.open()

    sockets[0]?.receive({ type: 'ready' })

    const late = handlers()
    const unsubscribeLate = createSessionChatAdapter(8, {
      origin: 'https://its.example.com',
      createSocket,
    }).subscribe?.(late)

    expect(late.onStatusChange).toHaveBeenLastCalledWith('live')
    expect(late.onResync).toHaveBeenCalledOnce()
    expect(sockets).toHaveLength(1)

    unsubscribeFirst?.()
    unsubscribeLate?.()
    expect(sockets[0]?.closed).toBe(true)
  })

  it('keeps the socket open until the last subscriber leaves', () => {
    const { sockets, createSocket } = socketFactory()
    const unsubscribeFirst = createSessionChatAdapter(7, {
      origin: 'https://its.example.com',
      createSocket,
    }).subscribe?.(handlers())
    const unsubscribeSecond = createSessionChatAdapter(8, {
      origin: 'https://its.example.com',
      createSocket,
    }).subscribe?.(handlers())

    sockets[0]?.open()
    unsubscribeFirst?.()

    expect(sockets[0]?.closed).toBe(false)

    unsubscribeSecond?.()
    expect(sockets[0]?.closed).toBe(true)
  })

  it('reconnects with backoff and asks each thread for the missed messages', () => {
    const { sockets, createSocket } = socketFactory()
    const first = handlers()
    const second = handlers()

    createSessionChatAdapter(7, { origin: 'https://its.example.com', createSocket }).subscribe?.(first)
    createSessionChatAdapter(8, { origin: 'https://its.example.com', createSocket }).subscribe?.(second)

    sockets[0]?.open()
    sockets[0]?.close()
    expect(first.onStatusChange).toHaveBeenLastCalledWith('reconnecting')
    expect(second.onStatusChange).toHaveBeenLastCalledWith('reconnecting')
    expect(first.onResync).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1_000)
    expect(sockets).toHaveLength(2)

    sockets[1]?.open()
    expect(first.onStatusChange).toHaveBeenLastCalledWith('live')
    expect(first.onResync).not.toHaveBeenCalled()
    sockets[1]?.receive({ type: 'ready' })
    expect(first.onResync).toHaveBeenCalledOnce()
    expect(second.onResync).toHaveBeenCalledOnce()
  })

  it('stops reconnecting after the caller unsubscribes', () => {
    const { sockets, createSocket } = socketFactory()
    const adapter = createSessionChatAdapter(7, {
      origin: 'https://its.example.com',
      createSocket,
    })

    const unsubscribe = adapter.subscribe?.(handlers())
    sockets[0]?.close()
    unsubscribe?.()

    vi.advanceTimersByTime(60_000)

    expect(sockets).toHaveLength(1)
    expect(sockets[0]?.closed).toBe(true)
  })
})
