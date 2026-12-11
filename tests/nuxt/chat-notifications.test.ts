import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createChatNotifications, DESKTOP_ENABLED_KEY, PRESENCE_TTL_MS } from '../../app/utils/chat-notifications'
import type { ChatServerFrame, ChatWireMessage } from '../../shared/types/chat'

const alerts: FakeNotification[] = []
class FakeNotification {
  static permission = 'granted'
  static requestPermission = vi.fn()
  onclick?: () => void
  onclose?: () => void
  close = vi.fn()
  constructor(readonly title: string, readonly options: NotificationOptions) { alerts.push(this) }
}
const stops: (() => void)[] = []
function message(id = 11, userId = 'other'): ChatWireMessage {
  return { id, threadId: 7, userId, plainTextBody: 'Live preview', createdAt: new Date().toISOString() }
}
function tab(userId = 'me', fetchMetadata = vi.fn(async (threadId: number, id: number) => ({
  senderName: 'Sender', conversationName: 'Channel', muted: false,
  message: { ...message(id), threadId },
}))) {
  let observer!: (frame: ChatServerFrame) => void
  let threadId: number | undefined
  const unsubscribe = vi.fn()
  const navigate = vi.fn()
  const instance = createChatNotifications({
    userId, fetchMetadata, getThreadId: () => threadId, navigate,
    subscribe: (listener) => { observer = listener; return unsubscribe },
  })
  stops.push(instance.stop)
  return {
    ...instance, fetchMetadata, navigate, unsubscribe,
    frame: (frame: ChatServerFrame) => observer(frame),
    ready: (cursor = 10) => observer({ type: 'ready', messageCursor: cursor }),
    receive: (msg = message()) => observer({ type: 'message.created', message: msg }),
    view: (id?: number) => { threadId = id; instance.updatePresence() },
  }
}
async function settle() { for (let i = 0; i < 20; i++) await Promise.resolve() }

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  localStorage.setItem(DESKTOP_ENABLED_KEY, 'true')
  alerts.length = 0
  FakeNotification.permission = 'granted'
  vi.stubGlobal('Notification', FakeNotification)
  vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  // Model the actual exclusive Web Lock, including release on errors.
  let previous = Promise.resolve()
  Object.defineProperty(navigator, 'locks', { configurable: true, value: {
    request: vi.fn((_name: string, options: { signal: AbortSignal }, callback: () => Promise<void>) => {
      const result = previous.then(() => { if (!options.signal.aborted) return callback() })
      previous = result.catch(() => {})
      return result
    }),
  } })
})
afterEach(() => {
  for (const stop of stops.splice(0)) stop()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('session-wide desktop delivery', () => {
  it('alerts outside chat, uses authorized metadata, and never requests permission', async () => {
    const a = tab()
    a.ready()
    a.receive()
    await settle()
    expect(alerts).toHaveLength(1)
    expect(alerts[0]!.title).toBe('Sender')
    expect(alerts[0]!.options.body).toBe('Live preview\nChannel')
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled()
  })
  it('excludes pre-ready/history/replay, own messages, and thread creation', async () => {
    const a = tab()
    a.receive()
    a.ready()
    a.receive(message(9))
    a.receive(message(11, 'me'))
    a.frame({ type: 'thread.created', thread: { id: 7, name: 'New', projectId: 1, createdAt: '', closedAt: null } })
    await settle()
    expect(a.fetchMetadata).not.toHaveBeenCalled()
    expect(alerts).toHaveLength(0)
    // Reconnection's new cursor excludes offline catch-up.
    a.ready(20)
    a.receive(message(19))
    a.receive(message(21))
    await settle()
    expect(alerts).toHaveLength(1)
  })
  it('elects one emitter across tabs and preserves dedup through remount/failover', async () => {
    const a = tab(), b = tab()
    a.ready(); b.ready()
    a.receive(); b.receive()
    await settle()
    expect(alerts).toHaveLength(1)
    a.stop()
    b.receive()
    b.receive(message(12))
    await settle()
    expect(alerts).toHaveLength(2)
    b.stop()
    const c = tab()
    c.ready()
    c.receive()
    await settle()
    expect(alerts).toHaveLength(2)
  })
  it('suppresses focused visible conversation in another tab regardless of scroll position', async () => {
    const a = tab(), b = tab()
    a.ready(); b.ready()
    vi.mocked(document.hasFocus).mockReturnValue(true)
    b.view(7)
    vi.mocked(document.hasFocus).mockReturnValue(false)
    a.receive()
    await settle()
    expect(alerts).toHaveLength(0)
    vi.mocked(document.hasFocus).mockReturnValue(true)
    b.view(8)
    vi.mocked(document.hasFocus).mockReturnValue(false)
    a.receive(message(12))
    await settle()
    expect(alerts).toHaveLength(1)
  })
  it('ignores hidden, unfocused, stale and other-account presence', async () => {
    const a = tab()
    a.ready()
    localStorage.setItem('its:desktop:me:presence:crashed', JSON.stringify({ active: true, threadId: 7, at: Date.now() - PRESENCE_TTL_MS - 1 }))
    localStorage.setItem('its:desktop:another:presence:open', JSON.stringify({ active: true, threadId: 7, at: Date.now() }))
    a.receive()
    await settle()
    expect(alerts).toHaveLength(1)
    expect(localStorage.getItem('its:desktop:me:presence:crashed')).toBeNull()
    vi.mocked(document.hasFocus).mockReturnValue(true)
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    a.view(7)
    a.receive(message(12))
    await settle()
    expect(alerts).toHaveLength(2)
  })
  it('drops muted and revoked messages without changing unread state', async () => {
    const a = tab()
    a.ready()
    a.fetchMetadata.mockResolvedValueOnce({ senderName: 'Sender', conversationName: 'Channel', muted: true, message: message() })
    a.receive()
    await settle()
    a.fetchMetadata.mockRejectedValueOnce(new Error('404'))
    a.receive(message(12))
    await settle()
    expect(alerts).toHaveLength(0)
    expect(a.fetchMetadata.mock.calls.map(call => call[0])).toEqual([7, 7])
  })
  it('cancels in-flight account work and closes notifications on logout', async () => {
    const a = tab()
    a.ready(); a.receive()
    await settle()
    a.stop()
    expect(alerts[0]!.close).toHaveBeenCalled()
    expect(a.unsubscribe).toHaveBeenCalledOnce()
    const b = tab()
    let resolve!: (value: Awaited<ReturnType<typeof b.fetchMetadata>>) => void
    b.fetchMetadata.mockReturnValueOnce(new Promise(done => { resolve = done }))
    b.ready(); b.receive(message(12))
    await settle()
    b.stop()
    resolve({ senderName: 'Sender', conversationName: 'Channel', muted: false, message: message(12) })
    await settle()
    expect(alerts).toHaveLength(1)
  })
  it('releases a stalled metadata lookup so another tab can deliver', async () => {
    const a = tab(), b = tab()
    a.fetchMetadata.mockReturnValueOnce(new Promise(() => {}))
    a.ready(); b.ready()
    a.receive()
    b.receive(message(12))
    await settle()
    expect(alerts).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(5_000)
    await settle()
    expect(alerts).toHaveLength(1)
    expect(alerts[0]!.options.tag).toContain('12')
  })
  it('releases held and queued locks on logout without waiting for stalled work', async () => {
    const a = tab(), b = tab(), cancelled = tab()
    a.fetchMetadata.mockReturnValueOnce(new Promise(() => {}))
    a.ready(); b.ready(); cancelled.ready()
    a.receive()
    cancelled.receive(message(12))
    b.receive(message(13))
    await settle()
    cancelled.stop()
    a.stop()
    await settle()
    expect(cancelled.fetchMetadata).not.toHaveBeenCalled()
    expect(alerts).toHaveLength(1)
    expect(alerts[0]!.options.tag).toContain('13')
  })
  it('reports a constructor-incompatible browser without reprompting or duplicate fallback', async () => {
    const unavailable = vi.fn()
    window.addEventListener('its:desktop-unavailable', unavailable)
    class IncompatibleNotification extends FakeNotification {
      constructor(title: string, options: NotificationOptions) {
        super(title, options)
        throw new TypeError('Use a service worker instead')
      }
    }
    vi.stubGlobal('Notification', IncompatibleNotification)
    const a = tab()
    a.ready(); a.receive()
    await settle()
    expect(unavailable).toHaveBeenCalledOnce()
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled()
    a.receive()
    await settle()
    expect(unavailable).toHaveBeenCalledOnce()
    window.removeEventListener('its:desktop-unavailable', unavailable)
  })
  it('expires old delivery claims and reports blocked presence storage once', async () => {
    localStorage.setItem('its:desktop:me:seen:1', String(Date.now() - 11 * 60_000))
    localStorage.setItem('its:desktop:me:seen:2', String(Date.now()))
    const a = tab()
    a.ready(); a.receive()
    await settle()
    expect(localStorage.getItem('its:desktop:me:seen:1')).toBeNull()
    expect(localStorage.getItem('its:desktop:me:seen:2')).not.toBeNull()
    expect(localStorage.getItem('its:desktop:me:seen:11')).not.toBeNull()
    a.stop()
    const unavailable = vi.fn()
    window.addEventListener('its:desktop-unavailable', unavailable)
    const spy = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('full') })
    tab()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(unavailable).toHaveBeenCalledOnce()
    spy.mockRestore()
    window.removeEventListener('its:desktop-unavailable', unavailable)
  })
  it('fails closed for legacy readiness without disrupting the feed', async () => {
    const a = tab()
    a.frame({ type: 'ready' })
    a.receive()
    await settle()
    expect(a.fetchMetadata).not.toHaveBeenCalled()
    a.ready()
    a.receive(message(12))
    await settle()
    expect(alerts).toHaveLength(1)
  })
  it('gracefully disables delivery when secure random UUID is unavailable', () => {
    vi.stubGlobal('crypto', {})
    const a = tab()
    expect(a.unsubscribe).not.toHaveBeenCalled()
    expect(a.fetchMetadata).not.toHaveBeenCalled()
    a.updatePresence()
    a.stop()
  })
  it.each(['disabled', 'denied', 'unsupported'])('fails safely when %s', async (state) => {
    if (state === 'disabled') localStorage.setItem(DESKTOP_ENABLED_KEY, 'false')
    if (state === 'denied') FakeNotification.permission = 'denied'
    if (state === 'unsupported') vi.stubGlobal('Notification', undefined)
    const a = tab()
    a.ready(); a.receive()
    await settle()
    expect(alerts).toHaveLength(0)
  })
  it('click immediately reuses the current tab through the protected route and never navigates after stop', async () => {
    vi.spyOn(window, 'focus').mockImplementation(() => {})
    const a = tab()
    a.ready(); a.receive()
    await settle()
    alerts[0]!.onclick?.()
    await settle()
    expect(window.focus).toHaveBeenCalledOnce()
    expect(a.fetchMetadata).toHaveBeenCalledTimes(1)
    expect(a.navigate).toHaveBeenCalledExactlyOnceWith(7)
    a.stop()
    alerts[0]!.onclick?.()
    await settle()
    expect(a.navigate).toHaveBeenCalledTimes(1)
  })
})
