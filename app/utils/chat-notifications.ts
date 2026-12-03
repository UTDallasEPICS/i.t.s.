import type { ChatServerFrame, ChatWireMessage } from '#shared/types/chat'
import { subscribeSessionChatEvents } from './chat-session-adapter'

export const DESKTOP_ENABLED_KEY = 'its:desktop:enabled'
export const PRESENCE_TTL_MS = 4_000

type Metadata = {
  senderName: string
  conversationName: string
  muted: boolean
  message: ChatWireMessage
}
type Presence = { threadId?: number, active: boolean, at: number }
type Options = {
  userId: string
  getThreadId: () => number | undefined
  navigate: (threadId: number) => void
  onUnavailable?: () => void
  /** Test seams keep the real transport and browser primitives independent. */
  subscribe?: (listener: (frame: ChatServerFrame) => void) => () => void
  fetchMetadata?: (threadId: number, messageId: number, signal: AbortSignal) => Promise<Metadata>
}

/**
 * A short, account-scoped Web Lock elects one emitter per event, rather than a
 * long-lived leader. Browser-managed lock release provides crash failover.
 * Claims are persisted BEFORE delivery: at-most-once wins over a duplicate if a
 * process crashes during the OS call. No cross-device coordination or push.
 */
export function createChatNotifications(options: Options) {
  if (typeof globalThis.crypto?.randomUUID !== 'function') {
    options.onUnavailable?.()
    window.dispatchEvent(new Event('its:desktop-unavailable'))
    return { stop() {}, updatePresence() {} }
  }
  const prefix = `its:desktop:${encodeURIComponent(options.userId)}:`
  const presencePrefix = `${prefix}presence:`
  const tabId = crypto.randomUUID()
  let stopped = false
  let cursor: number | undefined
  const notifications = new Set<Notification>()
  const abort = new AbortController()
  const fetchMetadata = options.fetchMetadata ?? ((threadId, messageId, signal) =>
    $fetch<Metadata>(`/api/chat/threads/${threadId}/notifications/${messageId}`, { signal, retry: 0 }))

  async function metadata(threadId: number, messageId: number) {
    const request = new AbortController()
    const cancel = () => request.abort()
    abort.signal.addEventListener('abort', cancel, { once: true })
    let timer: ReturnType<typeof setTimeout> | undefined
    let rejectAbort: (() => void) | undefined
    try {
      return await Promise.race([
        fetchMetadata(threadId, messageId, request.signal),
        new Promise<never>((_resolve, reject) => {
          rejectAbort = () => reject(new Error('Notification lookup cancelled'))
          request.signal.addEventListener('abort', rejectAbort, { once: true })
          timer = setTimeout(cancel, 5_000)
          if (abort.signal.aborted) cancel()
        }),
      ])
    } finally {
      clearTimeout(timer)
      abort.signal.removeEventListener('abort', cancel)
      if (rejectAbort) request.signal.removeEventListener('abort', rejectAbort)
    }
  }

  function unavailable() {
    options.onUnavailable?.()
    window.dispatchEvent(new Event('its:desktop-unavailable'))
  }
  function enabled() {
    return localStorage.getItem(DESKTOP_ENABLED_KEY) === 'true'
      && typeof Notification === 'function'
      && typeof Notification.requestPermission === 'function'
      && Notification.permission === 'granted'
      && typeof navigator.locks?.request === 'function'
  }
  function updatePresence() {
    if (stopped) return
    try {
      const presence: Presence = {
        threadId: options.getThreadId(),
        active: document.visibilityState === 'visible' && document.hasFocus(),
        at: Date.now(),
      }
      localStorage.setItem(presencePrefix + tabId, JSON.stringify(presence))
    } catch { unavailable() }
  }
  function isViewed(threadId: number) {
    updatePresence()
    const now = Date.now()
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i)
      if (!key?.startsWith(presencePrefix)) continue
      try {
        const presence = JSON.parse(localStorage.getItem(key) ?? 'null') as Presence | null
        if (!presence || now - presence.at > PRESENCE_TTL_MS || presence.at > now) {
          localStorage.removeItem(key)
        } else if (presence.active && presence.threadId === threadId) return true
      } catch { localStorage.removeItem(key) }
    }
    return false
  }
  async function deliver(message: ChatWireMessage) {
    try {
      if (stopped || !enabled()) return
      await navigator.locks.request(`${prefix}delivery`, { signal: abort.signal }, async () => {
        if (stopped || !enabled()) return
        const claim = `${prefix}seen:${message.id}`
        if (localStorage.getItem(claim)) return
        // Revalidate metadata, membership and shared mute on every event, not a
        // stale conversation cache. The response is the source of preview text.
        let context: Metadata
        try {
          context = await metadata(message.threadId, message.id)
        } catch { return }
        if (stopped || !enabled()) return
        localStorage.setItem(claim, '1')
        if (context.muted || context.message.userId === options.userId || isViewed(message.threadId)) return
        const notification = new Notification(context.senderName || 'Chat message', {
          body: `${context.message.plainTextBody}\n${context.conversationName}`,
          tag: `${prefix}${message.id}`,
        })
        notifications.add(notification)
        notification.onclose = () => notifications.delete(notification)
        notification.onclick = () => {
          notification.close()
          if (stopped) return
          // Reuse this tab immediately, preserving the click's user activation.
          // The normal route enforces login/access and shows unavailable threads.
          window.focus()
          options.navigate(message.threadId)
        }
      })
    } catch {
      // Denied access/network failures drop this alert. Constructor/storage/API
      // incompatibility must not crash chat or request permission.
      if (!stopped && typeof Notification === 'function' && Notification.permission === 'granted') unavailable()
    }
  }
  updatePresence()
  const interval = setInterval(updatePresence, 1_000)
  window.addEventListener('focus', updatePresence)
  window.addEventListener('blur', updatePresence)
  document.addEventListener('visibilitychange', updatePresence)
  const unsubscribe = (options.subscribe ?? subscribeSessionChatEvents)((frame) => {
    if (frame.type === 'ready') {
      cursor = frame.messageCursor
      return
    }
    if (frame.type !== 'message.created' || cursor === undefined) return
    const message = frame.message
    if (!Number.isSafeInteger(message.id) || message.id <= cursor || message.userId === options.userId) return
    void deliver(message)
  })
  function stop() {
    if (stopped) return
    stopped = true
    abort.abort()
    unsubscribe()
    clearInterval(interval)
    window.removeEventListener('focus', updatePresence)
    window.removeEventListener('blur', updatePresence)
    document.removeEventListener('visibilitychange', updatePresence)
    try { localStorage.removeItem(presencePrefix + tabId) } catch { /* unavailable storage */ }
    for (const notification of notifications) notification.close()
    notifications.clear()
  }
  return { stop, updatePresence }
}
