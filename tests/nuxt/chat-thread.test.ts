// @vitest-environment nuxt
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import ChatThread from '../../app/components/chat/ChatThread.vue'
import type { ChatAdapter, ChatMessagePage, ChatSubscriptionHandlers } from '../../app/types/chat'
import type { ChatWireMessage } from '../../shared/types/chat'
import { chatDraftKey, clearChatDrafts } from '../../app/utils/chat-drafts'

function wireMessage(id: number, plainTextBody = `message ${id}`, userId = 'a'): ChatWireMessage {
  return { id, threadId: 1, userId, plainTextBody, createdAt: '2026-10-23T12:00:00.000Z' }
}

function page(messages: ChatWireMessage[]): ChatMessagePage {
  return { messages, metadata: { hasMore: false } }
}

function createAdapter(overrides: Partial<ChatAdapter> = {}) {
  let handlers: ChatSubscriptionHandlers | undefined
  const unsubscribe = vi.fn()

  const adapter: ChatAdapter = {
    loadMessages: vi.fn(async () => page([wireMessage(1, 'Hello there')])),
    sendMessage: vi.fn(async (body: string) => wireMessage(2, body, 'b')),
    subscribe: vi.fn((next) => {
      handlers = next
      next.onStatusChange?.('live')
      return unsubscribe
    }),
    ...overrides,
  }

  return {
    adapter,
    unsubscribe,
    get handlers() {
      return handlers
    },
  }
}

let wrapper: Awaited<ReturnType<typeof mountSuspended<typeof ChatThread>>> | undefined
let fetchSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  localStorage.clear()
  fetchSpy = vi.spyOn(globalThis, 'fetch')
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  expect(fetchSpy).not.toHaveBeenCalled()
  fetchSpy.mockRestore()
})

async function mountThread(adapter: ChatAdapter, props: Record<string, unknown> = {}) {
  wrapper = await mountSuspended(ChatThread, {
    props: { adapter, ...props },
  })
  await flushPromises()
  return wrapper
}

function mockReadVisibility() {
  let callback: IntersectionObserverCallback = () => {}
  let target: Element | undefined
  vi.stubGlobal('IntersectionObserver', class {
    constructor(next: IntersectionObserverCallback) { callback = next }
    observe(element: Element) { target = element }
    disconnect() {}
  })
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  return {
    visibility,
    notify(visible = true) {
      callback([{ target, isIntersecting: visible, intersectionRatio: visible ? 1 : 0 } as IntersectionObserverEntry], {} as IntersectionObserver)
    },
  }
}

describe('ChatThread', () => {
  it('opens the panel by default when requested and lets the user close it', async () => {
    const { adapter } = createAdapter()
    const mounted = await mountThread(adapter, { panelOpenByDefault: true })
    expect(mounted.get('button[aria-label="Hide right panel"]').attributes('aria-expanded')).toBe('true')
    await mounted.get('button[aria-label="Hide right panel"]').trigger('click')
    expect(mounted.get('button[aria-label="Show right panel"]').attributes('aria-expanded')).toBe('false')
  })

  it('opens and hides the right panel without resetting the conversation', async () => {
    const { adapter } = createAdapter()
    const mounted = await mountThread(adapter)
    await mounted.get('textarea').setValue('Draft message')

    await mounted.get('button[aria-label="Show right panel"]').trigger('click')
    expect(mounted.get('button[aria-label="Hide right panel"]').attributes('aria-expanded')).toBe('true')
    await mounted.get('button[aria-label="Hide right panel"]').trigger('click')
    expect(mounted.get('button[aria-label="Show right panel"]').attributes('aria-expanded')).toBe('false')
    expect(mounted.get<HTMLTextAreaElement>('textarea').element.value).toBe('Draft message')
    expect(adapter.loadMessages).toHaveBeenCalledTimes(1)
  })

  it('retries a rejected read after three seconds and stops after success', async () => {
    const observer = mockReadVisibility()
    const markRead = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined)
    try {
      await mountThread(createAdapter().adapter, { markRead })
      vi.useFakeTimers()
      observer.notify()
      await flushPromises()
      expect(markRead).toHaveBeenCalledExactlyOnceWith(1)
      await vi.advanceTimersByTimeAsync(2999)
      expect(markRead).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(markRead).toHaveBeenCalledTimes(2)
      expect(markRead).toHaveBeenLastCalledWith(1)
      observer.notify()
      await vi.advanceTimersByTimeAsync(6000)
      expect(markRead).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    }
  })

  it.each(['hidden', 'not visible', 'unmounted'])('does not retry a failed read when %s', async (guard) => {
    const observer = mockReadVisibility()
    const markRead = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined)
    try {
      const mounted = await mountThread(createAdapter().adapter, { markRead })
      vi.useFakeTimers()
      observer.notify()
      await flushPromises()
      if (guard === 'hidden') observer.visibility.mockReturnValue('hidden')
      else if (guard === 'not visible') observer.notify(false)
      else {
        const clearTimer = vi.spyOn(globalThis, 'clearTimeout')
        mounted.unmount()
        wrapper = undefined
        expect(clearTimer).toHaveBeenCalled()
      }
      await vi.advanceTimersByTimeAsync(3000)
      expect(markRead).toHaveBeenCalledExactlyOnceWith(1)
      if (guard !== 'unmounted') {
        observer.visibility.mockReturnValue('visible')
        observer.notify()
        await flushPromises()
        expect(markRead).toHaveBeenCalledTimes(2)
      }
    } finally {
      vi.useRealTimers()
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    }
  })

  it('marks a newer visible message after the pending read completes', async () => {
    const observer = mockReadVisibility()
    let finish!: () => void
    const markRead = vi.fn().mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve })).mockResolvedValue(undefined)
    const subscription = createAdapter()
    try {
      await mountThread(subscription.adapter, { markRead })
      observer.notify()
      subscription.handlers?.onMessage(wireMessage(2))
      await flushPromises()
      observer.notify()
      expect(markRead).toHaveBeenCalledExactlyOnceWith(1)
      finish()
      await flushPromises()
      expect(markRead.mock.calls).toEqual([[1], [2]])
    } finally {
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    }
  })

  it('observes the new latest message during an older load even if that load fails, without moving the reader', async () => {
    const observer = mockReadVisibility()
    let rejectOlder!: (error: Error) => void
    const loadMessages = vi.fn<ChatAdapter['loadMessages']>()
      .mockResolvedValueOnce({ messages: [wireMessage(10)], metadata: { hasMore: true } })
      .mockImplementationOnce(() => new Promise((_, reject) => { rejectOlder = reject }))
    const subscription = createAdapter({ loadMessages })
    const markRead = vi.fn(async () => {})
    try {
      wrapper = await mountSuspended(ChatThread, {
        props: { adapter: subscription.adapter, markRead },
      })
      await flushPromises()
      const log = wrapper.get<HTMLElement>('[role="log"]')
      Object.defineProperties(log.element, {
        scrollHeight: { value: 1500, configurable: true },
        clientHeight: { value: 300, configurable: true },
      })
      log.element.scrollTop = 200
      await log.trigger('scroll')
      // Invoke the same click handler directly so the expected pagination error
      // is consumed by this test rather than escaping the button's emitted event.
      const loading = (wrapper.vm as unknown as { loadOlderMessages: () => Promise<void> }).loadOlderMessages()
      const rejected = expect(loading).rejects.toThrow('Older history unavailable')
      expect(loadMessages).toHaveBeenLastCalledWith({ before: 10 })
      subscription.handlers?.onMessage(wireMessage(11))
      await flushPromises()
      expect(log.element.scrollTop).toBe(200)
      expect(wrapper.text()).not.toContain('New messages ↓')
      const failure = new Error('Older history unavailable')
      rejectOlder(failure)
      await rejected
      await flushPromises()
      expect(log.element.scrollTop).toBe(200)
      observer.notify()
      await flushPromises()
      expect(markRead).toHaveBeenCalledExactlyOnceWith(11)
    } finally {
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    }
  })

  it('places a stable new-messages divider before the first unread message', async () => {
    const { adapter } = createAdapter({ loadMessages: vi.fn(async () => page([wireMessage(1), wireMessage(2), wireMessage(3)])) })
    const mounted = await mountThread(adapter, { firstUnreadMessageId: 2 })
    const items = mounted.findAll('[role="log"] li')
    expect(items.map(item => item.text())).toEqual(expect.arrayContaining(['New messages']))
    const divider = items.findIndex(item => item.text() === 'New messages')
    expect(items[divider + 1]?.text()).toContain('message 2')
    await mounted.setProps({ firstUnreadMessageId: null })
    expect(mounted.text()).toContain('New messages')
  })

  it('marks the latest message read only when it is fully visible in an active tab', async () => {
    let callback: IntersectionObserverCallback = () => {}
    let target: Element | undefined
    const disconnect = vi.fn()
    vi.stubGlobal('IntersectionObserver', class {
      constructor(next: IntersectionObserverCallback) { callback = next }
      observe(element: Element) { target = element }
      disconnect = disconnect
    })
    const markRead = vi.fn(async () => {})
    const { adapter } = createAdapter()
    try {
      const mounted = await mountThread(adapter, { markRead })
      expect(target).toBe(mounted.get('[data-latest-message]').element)
      const notify = (ratio: number) => callback([{
        target, isIntersecting: true, intersectionRatio: ratio,
      } as IntersectionObserverEntry], {} as IntersectionObserver)
      notify(0.5)
      await flushPromises()
      expect(markRead).not.toHaveBeenCalled()
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
      notify(1)
      await flushPromises()
      expect(markRead).not.toHaveBeenCalled()
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
      document.dispatchEvent(new Event('visibilitychange'))
      await flushPromises()
      expect(markRead).toHaveBeenCalledExactlyOnceWith(1)
      mounted.unmount()
      wrapper = undefined
      expect(disconnect).toHaveBeenCalled()
    } finally {
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    }
  })

  it('observes the bottom edge of a message taller than the message viewport', async () => {
    let callback: IntersectionObserverCallback = () => {}
    let target: Element | undefined
    vi.stubGlobal('IntersectionObserver', class {
      constructor(next: IntersectionObserverCallback) { callback = next }
      observe(element: Element) { target = element }
      disconnect() {}
    })
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(800)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300)
    const markRead = vi.fn(async () => {})
    const { adapter } = createAdapter()
    try {
      const mounted = await mountThread(adapter, { markRead })
      expect(target).toBe(mounted.get('[data-message-end]').element)
      callback([{ target, isIntersecting: true, intersectionRatio: 1 } as IntersectionObserverEntry], {} as IntersectionObserver)
      await flushPromises()
      expect(markRead).toHaveBeenCalledExactlyOnceWith(1)
    } finally {
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    }
  })

  it('attaches the observer after delayed initial resynchronization renders the messages', async () => {
    let observed: Element | undefined
    vi.stubGlobal('IntersectionObserver', class {
      observe(element: Element) { observed = element }
      disconnect() {}
    })
    let finishResync: (value: ChatMessagePage) => void = () => {}
    const loadMessages = vi.fn<ChatAdapter['loadMessages']>()
      .mockResolvedValueOnce(page([wireMessage(1)]))
      .mockImplementationOnce(() => new Promise(resolve => { finishResync = resolve }))
    const { adapter } = createAdapter({
      loadMessages,
      subscribe: (handlers) => {
        void handlers.onResync?.()
        return () => {}
      },
    })
    try {
      wrapper = await mountSuspended(ChatThread, { props: { adapter, markRead: vi.fn() } })
      await flushPromises()
      expect(observed).toBeUndefined()
      finishResync(page([]))
      await flushPromises()
      expect(observed).toBe(wrapper.get('[data-latest-message]').element)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('renders a loaded thread with author names and timestamps', async () => {
    const { adapter } = createAdapter()
    const mounted = await mountThread(adapter, {
      title: 'Community Website',
      authorNames: { a: 'Ada' },
      currentUserId: 'a',
    })

    expect(mounted.text()).toContain('Community Website')
    expect(mounted.get('[role="log"]').text()).toContain('Ada')
    expect(mounted.text()).toContain('Hello there')
    expect(mounted.text()).toContain('Live')
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('shows a loading state until history resolves', async () => {
    let resolveLoad: (value: ChatMessagePage) => void = () => {}
    const pending = new Promise<ChatMessagePage>((resolve) => {
      resolveLoad = resolve
    })
    const { adapter } = createAdapter({ loadMessages: vi.fn(() => pending) })

    wrapper = await mountSuspended(ChatThread, { props: { adapter } })

    expect(wrapper.text()).toContain('Loading messages…')
    expect(wrapper.get<HTMLTextAreaElement>('textarea').element.disabled).toBe(true)

    const log = wrapper.get<HTMLElement>('[role="log"]').element
    Object.defineProperty(log, 'scrollHeight', { value: 1500, configurable: true })

    resolveLoad(page([wireMessage(1, 'Loaded after all')]))
    await flushPromises()

    expect(wrapper.text()).toContain('Loaded after all')
    expect(wrapper.get<HTMLTextAreaElement>('textarea').element.disabled).toBe(false)
    expect(log.scrollTop).toBe(1500)
  })

  it('explains a failed load and retries without losing the shell', async () => {
    const loadMessages = vi
      .fn<ChatAdapter['loadMessages']>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(page([wireMessage(1, 'Back online')]))
    const { adapter } = createAdapter({ loadMessages })

    const mounted = await mountThread(adapter)

    expect(mounted.get('[role="alert"]').text()).toContain('Unable to load messages')

    const retry = mounted.findAll('button').find((button) => button.text().includes('Try again'))
    expect(retry).toBeDefined()
    await retry?.trigger('click')
    await flushPromises()

    expect(mounted.text()).toContain('Back online')
  })

  it('invites the first message in an empty thread', async () => {
    const { adapter } = createAdapter({ loadMessages: vi.fn(async () => page([])) })
    const mounted = await mountThread(adapter)

    expect(mounted.text()).toContain('No messages yet. Say hello.')
  })

  it('sends a trimmed message and clears the composer', async () => {
    const { adapter } = createAdapter()
    const mounted = await mountThread(adapter)

    await mounted.get('textarea').setValue('  Can you share the link?  ')
    await mounted.get('form').trigger('submit')
    await flushPromises()

    expect(adapter.sendMessage).toHaveBeenCalledExactlyOnceWith('Can you share the link?')
    expect(mounted.text()).toContain('Can you share the link?')
    expect(mounted.get<HTMLTextAreaElement>('textarea').element.value).toBe('')
  })

  it('keeps over-limit drafts editable, highlights overflow, and blocks sending', async () => {
    const { adapter } = createAdapter()
    const mounted = await mountThread(adapter)
    const input = mounted.get('textarea')
    await input.setValue('a'.repeat(4000))
    expect(mounted.text()).toContain('4000 / 4000')
    expect(mounted.get<HTMLButtonElement>('button[aria-label="Send message"]').element.disabled).toBe(false)
    await input.setValue(`${'a'.repeat(4000)}extra`)
    expect(mounted.get('mark').text()).toBe('extra')
    expect(input.attributes('aria-invalid')).toBe('true')
    expect(mounted.get<HTMLButtonElement>('button[aria-label="Send message"]').element.disabled).toBe(true)
    await mounted.get('form').trigger('submit')
    expect(adapter.sendMessage).not.toHaveBeenCalled()
    expect((input.element as HTMLTextAreaElement).value).toHaveLength(4005)
  })

  it('sends on Enter without inserting a newline', async () => {
    const { adapter } = createAdapter()
    const mounted = await mountThread(adapter)
    await mounted.get('textarea').setValue('Keyboard reply')
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    mounted.get('textarea').element.dispatchEvent(enter)
    await flushPromises()

    expect(enter.defaultPrevented).toBe(true)
    expect(adapter.sendMessage).toHaveBeenCalledExactlyOnceWith('Keyboard reply')
    expect(mounted.get<HTMLTextAreaElement>('textarea').element.value).toBe('')
  })

  it('leaves Shift+Enter to the textarea for a newline', async () => {
    const { adapter } = createAdapter()
    const mounted = await mountThread(adapter)
    await mounted.get('textarea').setValue('First line')
    const enter = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true })
    mounted.get('textarea').element.dispatchEvent(enter)
    await flushPromises()

    expect(enter.defaultPrevented).toBe(false)
    expect(adapter.sendMessage).not.toHaveBeenCalled()
  })

  it.each([{ isComposing: true }, { keyCode: 229 }])('does not send while confirming IME input (%j)', async (input) => {
    const { adapter } = createAdapter()
    const mounted = await mountThread(adapter)
    await mounted.get('textarea').setValue('Composing')
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...input })
    mounted.get('textarea').element.dispatchEvent(enter)
    await flushPromises()

    expect(enter.defaultPrevented).toBe(false)
    expect(adapter.sendMessage).not.toHaveBeenCalled()
  })

  it('keeps the draft when sending fails', async () => {
    const sendMessage = vi.fn(async (): Promise<ChatWireMessage> => {
      throw new Error('network down')
    })
    const { adapter } = createAdapter({ sendMessage })
    const mounted = await mountThread(adapter)

    await mounted.get('textarea').setValue('Draft I do not want to lose')
    await mounted.get('form').trigger('submit')
    await flushPromises()

    expect(mounted.get('[role="alert"]').text()).toContain('Unable to send message')
    expect(mounted.get<HTMLTextAreaElement>('textarea').element.value).toBe(
      'Draft I do not want to lose'
    )
  })

  it('appends messages pushed by the live feed', async () => {
    const subscription = createAdapter()
    const mounted = await mountThread(subscription.adapter)

    subscription.handlers?.onMessage(wireMessage(2, 'Arrived over the socket', 'b'))
    await mounted.vm.$nextTick()

    expect(mounted.text()).toContain('Arrived over the socket')
  })

  it('preserves the reader position and offers a jump button when scrolled away', async () => {
    const subscription = createAdapter()
    const mounted = await mountThread(subscription.adapter)
    const log = mounted.get<HTMLElement>('[role="log"]')
    Object.defineProperties(log.element, {
      scrollHeight: { value: 1500, configurable: true },
      clientHeight: { value: 300, configurable: true },
    })
    log.element.scrollTop = 200
    await log.trigger('scroll')

    subscription.handlers?.onMessage(wireMessage(2, 'New message'))
    await flushPromises()

    expect(log.element.scrollTop).toBe(200)
    const jump = mounted.findAll('button').find(button => button.text() === 'New messages ↓')
    expect(jump).toBeDefined()
    await jump!.trigger('click')
    await flushPromises()
    expect(log.element.scrollTop).toBe(1500)
    expect(mounted.text()).not.toContain('New messages ↓')
  })

  it('follows incoming messages when already near the bottom', async () => {
    const subscription = createAdapter()
    const mounted = await mountThread(subscription.adapter)
    const log = mounted.get<HTMLElement>('[role="log"]')
    Object.defineProperties(log.element, {
      scrollHeight: { value: 1500, configurable: true },
      clientHeight: { value: 300, configurable: true },
    })
    log.element.scrollTop = 1180
    await log.trigger('scroll')

    subscription.handlers?.onMessage(wireMessage(2))
    await flushPromises()

    expect(log.element.scrollTop).toBe(1500)
    expect(mounted.text()).not.toContain('New messages ↓')
  })

  it('scrolls to the sent message even when previously reading older messages', async () => {
    const { adapter } = createAdapter()
    const mounted = await mountThread(adapter)
    const log = mounted.get<HTMLElement>('[role="log"]')
    Object.defineProperties(log.element, {
      scrollHeight: { value: 1500, configurable: true },
      clientHeight: { value: 300, configurable: true },
    })
    log.element.scrollTop = 200
    await log.trigger('scroll')
    await mounted.get('textarea').setValue('My reply')
    await mounted.get('form').trigger('submit')
    await flushPromises()

    expect(log.element.scrollTop).toBe(1500)
    expect(mounted.text()).not.toContain('New messages ↓')
  })

  it('restores drafts for the same user and thread, not another user or thread', async () => {
    const { adapter } = createAdapter()
    localStorage.setItem(chatDraftKey('b', 1), 'Saved draft')
    const mounted = await mountThread(adapter, { currentUserId: 'b', threadId: 1 })
    expect(mounted.get<HTMLTextAreaElement>('textarea').element.value).toBe('Saved draft')
    await mounted.get('textarea').setValue('Updated draft')
    expect(localStorage.getItem(chatDraftKey('b', 1))).toBe('Updated draft')

    mounted.unmount()
    const other = await mountThread(adapter, { currentUserId: 'b', threadId: 2 })
    expect(other.get<HTMLTextAreaElement>('textarea').element.value).toBe('')
    other.unmount()
    const otherUser = await mountThread(adapter, { currentUserId: 'c', threadId: 1 })
    expect(otherUser.get<HTMLTextAreaElement>('textarea').element.value).toBe('')
    otherUser.unmount()
    const restored = await mountThread(adapter, { currentUserId: 'b', threadId: 1 })
    expect(restored.get<HTMLTextAreaElement>('textarea').element.value).toBe('Updated draft')
  })

  it('clears the persisted draft only after a successful send', async () => {
    const sendMessage = vi.fn<ChatAdapter['sendMessage']>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(wireMessage(2, 'Saved reply', 'b'))
    const { adapter } = createAdapter({ sendMessage })
    const mounted = await mountThread(adapter, { currentUserId: 'b', threadId: 1 })
    await mounted.get('textarea').setValue('Saved reply')
    await mounted.get('form').trigger('submit')
    await flushPromises()
    expect(localStorage.getItem(chatDraftKey('b', 1))).toBe('Saved reply')

    await mounted.get('form').trigger('submit')
    await flushPromises()
    expect(localStorage.getItem(chatDraftKey('b', 1))).toBeNull()
  })

  it('does not erase a newer draft typed while sending', async () => {
    let resolveSend!: (message: ChatWireMessage) => void
    const { adapter } = createAdapter({ sendMessage: () => new Promise(resolve => { resolveSend = resolve }) })
    const mounted = await mountThread(adapter, { currentUserId: 'b', threadId: 1 })
    await mounted.get('textarea').setValue('First reply')
    await mounted.get('form').trigger('submit')
    await mounted.get('textarea').setValue('Next reply')
    resolveSend(wireMessage(2, 'First reply', 'b'))
    await flushPromises()

    expect(mounted.get<HTMLTextAreaElement>('textarea').element.value).toBe('Next reply')
    expect(localStorage.getItem(chatDraftKey('b', 1))).toBe('Next reply')
  })

  it('still sends when draft storage is unavailable', async () => {
    const storage = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    try {
      const { adapter } = createAdapter()
      const mounted = await mountThread(adapter, { currentUserId: 'b', threadId: 1 })
      await mounted.get('textarea').setValue('Still sendable')
      await mounted.get('form').trigger('submit')
      await flushPromises()
      expect(adapter.sendMessage).toHaveBeenCalledWith('Still sendable')
      expect(mounted.get<HTMLTextAreaElement>('textarea').element.value).toBe('')
    } finally {
      storage.mockRestore()
    }
  })

  it('clears only chat drafts on sign-out and responds to storage removals in another tab', async () => {
    const { adapter } = createAdapter()
    const mounted = await mountThread(adapter, { currentUserId: 'b', threadId: 1 })
    await mounted.get('textarea').setValue('Private draft')
    localStorage.setItem('unrelated-setting', 'keep')
    clearChatDrafts()
    expect(localStorage.getItem(chatDraftKey('b', 1))).toBeNull()
    expect(localStorage.getItem('unrelated-setting')).toBe('keep')
    window.dispatchEvent(new StorageEvent('storage', { key: chatDraftKey('b', 1), newValue: null }))
    await flushPromises()
    expect(mounted.get<HTMLTextAreaElement>('textarea').element.value).toBe('')
  })

  it('reports connection changes to the reader', async () => {
    const subscription = createAdapter()
    const mounted = await mountThread(subscription.adapter)

    expect(mounted.text()).toContain('Live')

    subscription.handlers?.onStatusChange?.('reconnecting')
    await mounted.vm.$nextTick()
    expect(mounted.text()).toContain('Reconnecting…')

    subscription.handlers?.onStatusChange?.('offline')
    await mounted.vm.$nextTick()
    expect(mounted.text()).toContain('Live updates unavailable')
  })

  it('hides the live status when the adapter has no live feed', async () => {
    const { adapter } = createAdapter({ subscribe: undefined })
    const mounted = await mountThread(adapter)

    expect(mounted.text()).toContain('Hello there')
    expect(mounted.text()).not.toContain('Live updates unavailable')
    expect(mounted.text()).not.toContain('Live')
  })

  it('closes the feed when it unmounts', async () => {
    const { adapter, unsubscribe } = createAdapter()
    wrapper = await mountSuspended(ChatThread, { props: { adapter } })
    await flushPromises()

    wrapper.unmount()
    wrapper = undefined

    expect(unsubscribe).toHaveBeenCalledOnce()
  })
})

describe('ChatThread isolation', () => {
  // Read from the repo root: the Nuxt test environment does not hand back a
  // file:// URL from import.meta.url.
  const sources = {
    component: readFileSync('app/components/chat/ChatThread.vue', 'utf8'),
    composable: readFileSync('app/composables/useChatThread.ts', 'utf8'),
  }

  it.each(Object.entries(sources))(
    'keeps ITS-only auth and routing code out of %s',
    (_name, source) => {
      for (const forbidden of [
        'better-auth',
        'auth-client',
        'definePageMeta',
        'navigateTo',
        'useRoute',
        'middleware',
      ]) {
        expect(source).not.toContain(forbidden)
      }
    }
  )
})
