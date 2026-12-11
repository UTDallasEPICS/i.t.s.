import { computed, onMounted, onScopeDispose, ref, watch, type Ref } from 'vue'
import { createChatNotifications, DESKTOP_ENABLED_KEY, DESKTOP_UNAVAILABLE_EVENT } from '../utils/chat-notifications'
import { setSessionChatAccount } from '../utils/chat-session-adapter'

const enabledKey = DESKTOP_ENABLED_KEY
const dismissedKey = 'its:desktop:dismissed'
const settingsEvent = 'its:desktop-settings'
const unavailableEvent = DESKTOP_UNAVAILABLE_EVENT
// Retain constructor failures that occur while the chat/settings page is closed.
const notificationUnavailable = ref(false)

/** Browser installation preferences; deliberately independent of account/email. */
export function useDesktopNotifications() {
  const supported = ref(false)
  const enabled = ref(false)
  const dismissed = ref(false)
  const permission = ref<NotificationPermission>('default')
  const requesting = ref(false)
  const unavailable = ref(notificationUnavailable.value)
  let storageWritable = false
  let disposed = false
  let enableGeneration = 0

  function sync() {
    try {
      supported.value = storageWritable && typeof window.Notification === 'function'
        && typeof window.Notification.requestPermission === 'function'
        && typeof navigator.locks?.request === 'function'
        && window.isSecureContext !== false
      enabled.value = window.localStorage.getItem(enabledKey) === 'true'
      dismissed.value = window.localStorage.getItem(dismissedKey) === 'true'
      if (supported.value) permission.value = window.Notification.permission
    } catch {
      supported.value = false
    }
  }

  function write(key: string, value: boolean) {
    try {
      window.localStorage.setItem(key, String(value))
      window.dispatchEvent(new Event(settingsEvent))
    } catch {
      supported.value = false
    }
  }

  async function enable() {
    if (disposed || !supported.value || unavailable.value || requesting.value || permission.value === 'denied') return
    const generation = ++enableGeneration
    requesting.value = true
    try {
      // Permission is requested only by an explicit user action.
      const result = window.Notification.permission === 'granted'
        ? 'granted'
        : await window.Notification.requestPermission()
      if (disposed || generation !== enableGeneration) return
      permission.value = result
      if (result === 'granted') write(enabledKey, true)
    } catch {
      if (!disposed && generation === enableGeneration) window.dispatchEvent(new Event(unavailableEvent))
    } finally {
      requesting.value = false
    }
  }

  function markUnavailable() {
    unavailable.value = true
  }
  function syncStorage(event: StorageEvent) {
    if (event.key !== null && event.key !== enabledKey && event.key !== dismissedKey) return
    if (event.storageArea && event.storageArea !== window.localStorage) return
    if (event.key === null || event.key === enabledKey) enableGeneration++
    sync()
  }
  function syncSettings() {
    // A same-tab settings action is newer than a pending permission prompt.
    enableGeneration++
    sync()
  }
  onMounted(() => {
    // Probe only at initialization. Storage events must never write back:
    // otherwise two open settings tabs continually wake each other.
    try {
      const probe = 'its:desktop:storage-probe'
      window.localStorage.setItem(probe, '1')
      window.localStorage.removeItem(probe)
      storageWritable = true
    } catch {
      storageWritable = false
    }
    sync()
    window.addEventListener('storage', syncStorage)
    window.addEventListener('focus', sync)
    window.addEventListener(settingsEvent, syncSettings)
    window.addEventListener(unavailableEvent, markUnavailable)
  })
  onScopeDispose(() => {
    disposed = true
    enableGeneration++
    if (typeof window === 'undefined') return
    window.removeEventListener('storage', syncStorage)
    window.removeEventListener('focus', sync)
    window.removeEventListener(settingsEvent, syncSettings)
    window.removeEventListener(unavailableEvent, markUnavailable)
  })
  return {
    supported, enabled, dismissed, permission, requesting, unavailable,
    invite: computed(() => supported.value && !unavailable.value && !enabled.value
      && !dismissed.value && permission.value !== 'denied'),
    enable,
    disable: () => {
      enableGeneration++
      write(enabledKey, false)
    },
    dismiss: () => write(dismissedKey, true),
  }
}

/** Mount once at the app boundary, not at the chat page boundary. */
export function useDesktopNotificationSession(
  userId: Ref<string | undefined>,
  getPath: () => string,
  navigate: (threadId: number) => void,
) {
  let controller: ReturnType<typeof createChatNotifications> | undefined
  let unwatch: (() => void) | undefined
  let unwatchRoute: (() => void) | undefined
  let active = false
  function optedIn() {
    try {
      return window.localStorage.getItem(enabledKey) === 'true'
        && typeof window.Notification === 'function'
        && window.Notification.permission === 'granted'
    } catch {
      return false
    }
  }
  // The controller holds a socket and writes presence every second, so it only
  // runs while this browser has opted in.
  function sync() {
    const wanted = active && !!userId.value && optedIn()
    if (wanted && !controller) {
      controller = createChatNotifications({
        userId: userId.value!,
        getThreadId: () => {
          const match = /^\/chat\/(\d+)\/?$/.exec(getPath().split(/[?#]/)[0]!)
          const id = match ? Number(match[1]) : undefined
          return id && Number.isSafeInteger(id) ? id : undefined
        },
        navigate,
        onUnavailable: () => { notificationUnavailable.value = true },
      })
    } else if (!wanted && controller) {
      controller.stop()
      controller = undefined
    }
  }
  function syncStorage(event: StorageEvent) {
    if (event.key === null || event.key === enabledKey) sync()
  }
  function stop() {
    active = false
    sync()
    setSessionChatAccount(undefined)
  }
  function start() {
    controller?.stop()
    controller = undefined
    active = true
    setSessionChatAccount(userId.value)
    sync()
  }
  onMounted(() => {
    unwatch = watch(userId, start, { immediate: true, flush: 'sync' })
    unwatchRoute = watch(getPath, () => controller?.updatePresence(), { flush: 'post' })
    window.addEventListener(settingsEvent, sync)
    window.addEventListener('storage', syncStorage)
  })
  onScopeDispose(() => {
    unwatch?.()
    unwatchRoute?.()
    if (typeof window !== 'undefined') {
      window.removeEventListener(settingsEvent, sync)
      window.removeEventListener('storage', syncStorage)
    }
    stop()
  })
  return { stop, start }
}
