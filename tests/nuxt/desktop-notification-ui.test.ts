// @vitest-environment nuxt
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, nextTick, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import Settings from '../../app/components/chat/DesktopNotificationSettings.vue'
import ConversationMute from '../../app/components/chat/ConversationMute.vue'
import App from '../../app/app.vue'
import { useDesktopNotificationSession } from '../../app/composables/useDesktopNotifications'

const { createMock, fetchMock, sessionMock, signOutMock, accountMock } = vi.hoisted(() => ({
  createMock: vi.fn(), fetchMock: vi.fn(), sessionMock: vi.fn(), signOutMock: vi.fn(), accountMock: vi.fn(),
}))
vi.mock('../../app/utils/chat-notifications', async importOriginal => ({
  ...await importOriginal<typeof import('../../app/utils/chat-notifications')>(),
  createChatNotifications: createMock,
}))
vi.mock('../../app/utils/chat-session-adapter', () => ({ setSessionChatAccount: accountMock }))
vi.mock('../../app/utils/auth-client', () => ({
  authClient: { useSession: sessionMock, signOut: signOutMock },
}))
mockNuxtImport('$fetch', () => fetchMock)

let wrappers: { unmount: () => void }[] = []
const requestPermission = vi.fn()
beforeEach(() => {
  localStorage.clear()
  requestPermission.mockReset().mockResolvedValue('granted')
  vi.stubGlobal('Notification', Object.assign(function Notification() {}, {
    permission: 'default', requestPermission,
  }))
  vi.spyOn(navigator, 'locks', 'get').mockReturnValue({ request: vi.fn() } as unknown as LockManager)
  createMock.mockReset().mockImplementation(() => ({ stop: vi.fn(), updatePresence: vi.fn() }))
  fetchMock.mockReset()
  accountMock.mockReset()
})
afterEach(() => {
  wrappers.forEach(wrapper => wrapper.unmount())
  wrappers = []
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
async function settings() {
  const wrapper = await mountSuspended(Settings)
  wrappers.push(wrapper)
  return wrapper
}
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(yes => { resolve = yes })
  return { promise, resolve }
}

describe('browser-local desktop settings', () => {
  it('never prompts on mount; enables only on explicit click and leaves email untouched', async () => {
    const wrapper = await settings()
    expect(requestPermission).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('Message text may appear in OS notifications')
    await wrapper.get('button').trigger('click')
    await flushPromises()
    expect(requestPermission).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem('its:desktop:enabled')).toBe('true')
    expect(fetchMock).not.toHaveBeenCalled()
    await wrapper.get('details button').trigger('click')
    expect(localStorage.getItem('its:desktop:enabled')).toBe('false')
  })

  it.each(['default', 'denied'] as const)('does not enable after a %s permission result', async (result) => {
    requestPermission.mockResolvedValueOnce(result)
    const wrapper = await settings()
    await wrapper.get('button').trigger('click')
    await flushPromises()
    expect(requestPermission).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem('its:desktop:enabled')).not.toBe('true')
    if (result === 'denied') expect(wrapper.text()).toContain("browser's site settings")
  })

  it('handles a rejected permission request without enabling or retrying', async () => {
    requestPermission.mockRejectedValueOnce(new Error('not supported'))
    const wrapper = await settings()
    await wrapper.get('button').trigger('click')
    await flushPromises()
    expect(requestPermission).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem('its:desktop:enabled')).not.toBe('true')
    expect(wrapper.text()).toContain('unavailable in this browser')
  })

  it('enables already-granted permission without requesting it again', async () => {
    Object.defineProperty(Notification, 'permission', { value: 'granted', configurable: true })
    const wrapper = await settings()
    expect(localStorage.getItem('its:desktop:enabled')).toBeNull()
    await wrapper.get('button').trigger('click')
    expect(requestPermission).not.toHaveBeenCalled()
    expect(localStorage.getItem('its:desktop:enabled')).toBe('true')
  })

  it.each(['disposal', 'storage', 'settings'] as const)('ignores a pending permission result after newer %s', async (action) => {
    const permission = deferred<NotificationPermission>()
    requestPermission.mockReturnValueOnce(permission.promise)
    const wrapper = await settings()
    await wrapper.get('button').trigger('click')
    if (action === 'disposal') {
      wrapper.unmount()
      wrappers = []
    } else {
      localStorage.setItem('its:desktop:enabled', 'false')
      window.dispatchEvent(action === 'storage'
        ? new StorageEvent('storage', { key: 'its:desktop:enabled' })
        : new Event('its:desktop-settings'))
    }
    permission.resolve('granted')
    await flushPromises()
    expect(localStorage.getItem('its:desktop:enabled')).not.toBe('true')
  })

  it('persists invitation dismissal but keeps accessible settings', async () => {
    const wrapper = await settings()
    await wrapper.findAll('button')[1]!.trigger('click')
    expect(localStorage.getItem('its:desktop:dismissed')).toBe('true')
    expect(wrapper.text()).not.toContain('Get desktop notifications for new messages')
    expect(wrapper.get('summary').text()).toBe('Desktop notification settings')
    const again = await settings()
    expect(again.text()).not.toContain('Get desktop notifications for new messages')
    expect(requestPermission).not.toHaveBeenCalled()
  })

  it('provides denied guidance without an invitation or prompt', async () => {
    Object.defineProperty(Notification, 'permission', { value: 'denied', configurable: true })
    const wrapper = await settings()
    expect(wrapper.text()).toContain("browser's site settings")
    expect(wrapper.findAll('button')).toHaveLength(0)
    expect(requestPermission).not.toHaveBeenCalled()
  })

  it('requires Web Locks and accessible local storage', async () => {
    vi.spyOn(navigator, 'locks', 'get').mockReturnValue(undefined as unknown as LockManager)
    const noLocks = await settings()
    expect(noLocks.text()).toContain('unavailable in this browser')
    vi.spyOn(navigator, 'locks', 'get').mockReturnValue({ request: vi.fn() } as unknown as LockManager)
    const storageSpy = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    const noStorage = await settings()
    expect(noStorage.text()).toContain('unavailable in this browser')
    expect(requestPermission).not.toHaveBeenCalled()
    storageSpy.mockRestore()
  })

  it('handles missing APIs and constructor failure events without reprompting', async () => {
    const wrapper = await settings()
    window.dispatchEvent(new Event('its:desktop-unavailable'))
    await nextTick()
    expect(wrapper.text()).toContain('unavailable in this browser')
    expect(wrapper.text()).not.toContain('Get desktop notifications for new messages')
    vi.stubGlobal('Notification', undefined)
    const unsupported = await settings()
    expect(unsupported.text()).toContain('unavailable in this browser')
    expect(requestPermission).not.toHaveBeenCalled()
  })

  it('reacts to cross-tab preference changes', async () => {
    const wrapper = await settings()
    localStorage.setItem('its:desktop:dismissed', 'true')
    window.dispatchEvent(new StorageEvent('storage', { key: 'its:desktop:dismissed' }))
    await nextTick()
    expect(wrapper.text()).not.toContain('Get desktop notifications for new messages')
  })

  it('never writes on storage events and ignores presence/unrelated keys', async () => {
    const wrapper = await settings()
    localStorage.setItem('its:desktop:dismissed', 'true')
    const setSpy = vi.spyOn(window.localStorage, 'setItem')
    const removeSpy = vi.spyOn(window.localStorage, 'removeItem')
    try {
      window.dispatchEvent(new StorageEvent('storage', { key: 'its:desktop:presence:a' }))
      await nextTick()
      expect(wrapper.text()).toContain('Get desktop notifications for new messages')
      window.dispatchEvent(new StorageEvent('storage', { key: 'its:desktop:dismissed' }))
      await nextTick()
      expect(wrapper.text()).not.toContain('Get desktop notifications for new messages')
      localStorage.clear()
      window.dispatchEvent(new StorageEvent('storage', { key: null }))
      await nextTick()
      expect(wrapper.text()).toContain('Get desktop notifications for new messages')
      window.dispatchEvent(new Event('focus'))
      await nextTick()
      expect(setSpy).not.toHaveBeenCalled()
      expect(removeSpy).not.toHaveBeenCalled()
    } finally {
      setSpy.mockRestore()
      removeSpy.mockRestore()
    }
  })
})

describe('app notification lifecycle', () => {
  function optIn() {
    localStorage.setItem('its:desktop:enabled', 'true')
    vi.stubGlobal('Notification', Object.assign(function Notification() {}, {
      permission: 'granted', requestPermission,
    }))
  }

  it('runs the controller only while this browser has opted in', async () => {
    const id = ref<string | undefined>('a')
    const wrapper = mount(defineComponent({
      setup() {
        useDesktopNotificationSession(id, () => '/tickets', vi.fn())
        return () => null
      },
    }))
    wrappers.push(wrapper)
    expect(accountMock).toHaveBeenCalledWith('a')
    expect(createMock).not.toHaveBeenCalled()
    optIn()
    window.dispatchEvent(new Event('its:desktop-settings'))
    expect(createMock).toHaveBeenCalledTimes(1)
    window.dispatchEvent(new Event('its:desktop-settings'))
    expect(createMock).toHaveBeenCalledTimes(1)
    localStorage.setItem('its:desktop:enabled', 'false')
    window.dispatchEvent(new StorageEvent('storage', { key: 'its:desktop:enabled' }))
    expect(createMock.mock.results[0]!.value.stop).toHaveBeenCalledTimes(1)
  })

  it('wires the real app shell and stops before the logout request completes', async () => {
    optIn()
    const session = ref<{ user: { id: string; name: string } } | null>({ user: { id: 'shell-user', name: 'Test' } })
    sessionMock.mockResolvedValue({ data: session })
    const signOut = deferred<{ error: { message: string } }>()
    signOutMock.mockReturnValue(signOut.promise)
    const wrapper = await mountSuspended(App, {
      global: { stubs: {
        NuxtPage: true,
        UDropdownMenu: {
          props: ['items'],
          template: '<button aria-label="Test logout" @click="items[2].onSelect()">Logout</button>',
        },
      } },
    })
    wrappers.push(wrapper)
    expect(createMock.mock.calls[0]![0].userId).toBe('shell-user')
    const first = createMock.mock.results[0]!.value
    await wrapper.get('[aria-label="Test logout"]').trigger('click')
    expect(first.stop).toHaveBeenCalledTimes(1)
    expect(accountMock).toHaveBeenLastCalledWith(undefined)
    expect(signOutMock).toHaveBeenCalledTimes(1)
    signOut.resolve({ error: { message: 'Try again' } })
    await flushPromises()
    expect(createMock).toHaveBeenCalledTimes(2)
    session.value = null
    expect(createMock.mock.results[1]!.value.stop).toHaveBeenCalledTimes(1)
  })

  it('starts outside chat, synchronously stops on account switch/logout, refreshes route presence, and disposes', async () => {
    optIn()
    const id = ref<string | undefined>('a')
    const path = ref('/tickets')
    const navigate = vi.fn()
    const wrapper = mount(defineComponent({
      setup() {
        useDesktopNotificationSession(id, () => path.value, navigate)
        return () => null
      },
    }))
    wrappers.push(wrapper)
    expect(createMock).toHaveBeenCalledTimes(1)
    expect(accountMock).toHaveBeenCalledWith('a')
    const first = createMock.mock.results[0]!.value
    const options = createMock.mock.calls[0]![0]
    expect(options.getThreadId()).toBeUndefined()
    path.value = '/chat/12?from=notification'
    await nextTick()
    expect(options.getThreadId()).toBe(12)
    expect(first.updatePresence).toHaveBeenCalledTimes(1)
    path.value = '/chat/12/'
    await nextTick()
    expect(options.getThreadId()).toBe(12)
    expect(first.updatePresence).toHaveBeenCalledTimes(2)
    options.navigate(12)
    expect(navigate).toHaveBeenCalledWith(12)
    id.value = 'b'
    expect(first.stop).toHaveBeenCalledTimes(1)
    expect(createMock.mock.calls[1]![0].userId).toBe('b')
    expect(accountMock.mock.calls.map(call => call[0])).toEqual(['a', 'b'])
    const second = createMock.mock.results[1]!.value
    id.value = undefined
    expect(second.stop).toHaveBeenCalledTimes(1)
    expect(accountMock).toHaveBeenLastCalledWith(undefined)
    id.value = 'c'
    const third = createMock.mock.results[2]!.value
    wrapper.unmount()
    wrappers = []
    expect(third.stop).toHaveBeenCalledTimes(1)
    expect(accountMock).toHaveBeenLastCalledWith(undefined)
    id.value = 'd'
    expect(createMock).toHaveBeenCalledTimes(3)
  })
})

describe('conversation mute', () => {
  it('reports a rejected PUT and supports retrying without an optimistic mute', async () => {
    fetchMock.mockResolvedValueOnce({ muted: false })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ muted: false })
      .mockResolvedValueOnce({ muted: true })
    const wrapper = await mountSuspended(ConversationMute, { props: { threadId: 7 } })
    wrappers.push(wrapper)
    await flushPromises()
    await wrapper.get('button').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('Could not save')
    expect(wrapper.get('button').text()).toContain('Retry')
    await wrapper.get('button').trigger('click')
    await flushPromises()
    expect(wrapper.get('button').attributes('aria-pressed')).toBe('false')
    await wrapper.get('button').trigger('click')
    await flushPromises()
    expect(wrapper.get('button').attributes('aria-pressed')).toBe('true')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })

  it('refreshes external changes on focus, skips pending saves, and removes its listener', async () => {
    fetchMock.mockResolvedValueOnce({ muted: false }).mockResolvedValueOnce({ muted: true })
    const wrapper = await mountSuspended(ConversationMute, { props: { threadId: 7 } })
    wrappers.push(wrapper)
    await flushPromises()
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(wrapper.get('button').attributes('aria-pressed')).toBe('true')
    const save = deferred<{ muted: boolean }>()
    fetchMock.mockReturnValueOnce(save.promise)
    await wrapper.get('button').trigger('click')
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledTimes(3)
    save.resolve({ muted: false })
    await flushPromises()
    expect(wrapper.get('button').attributes('aria-pressed')).toBe('false')
    wrapper.unmount()
    wrappers = []
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('loads and updates the shared desktop/email mute without any unread request', async () => {
    fetchMock.mockResolvedValueOnce({ muted: false }).mockResolvedValueOnce({ muted: true })
    const wrapper = await mountSuspended(ConversationMute, { props: { threadId: 7 } })
    wrappers.push(wrapper)
    await flushPromises()
    await wrapper.get('button').trigger('click')
    await flushPromises()
    expect(fetchMock.mock.calls.map(call => call[0])).toEqual(['/api/chat/threads/7/mute', '/api/chat/threads/7/mute'])
    expect(fetchMock.mock.calls[1]![1]).toMatchObject({ method: 'PUT', body: { muted: true } })
    expect(wrapper.get('button').attributes('aria-pressed')).toBe('true')
    expect(wrapper.text()).toContain('Mute stops desktop notifications')
  })

  it('aborts old routes and ignores late GET and PUT results', async () => {
    const oldGet = deferred<{ muted: boolean }>()
    fetchMock.mockReturnValueOnce(oldGet.promise).mockResolvedValueOnce({ muted: false })
    const wrapper = await mountSuspended(ConversationMute, { props: { threadId: 1 } })
    wrappers.push(wrapper)
    const oldSignal = fetchMock.mock.calls[0]![1].signal as AbortSignal
    await wrapper.setProps({ threadId: 2 })
    await flushPromises()
    expect(oldSignal.aborted).toBe(true)
    oldGet.resolve({ muted: true })
    await flushPromises()
    expect(wrapper.get('button').attributes('aria-pressed')).toBe('false')
    const oldPut = deferred<{ muted: boolean }>()
    fetchMock.mockReturnValueOnce(oldPut.promise).mockResolvedValueOnce({ muted: false })
    await wrapper.get('button').trigger('click')
    await wrapper.setProps({ threadId: 3 })
    await flushPromises()
    oldPut.resolve({ muted: true })
    await flushPromises()
    expect(wrapper.get('button').attributes('aria-pressed')).toBe('false')
    wrapper.unmount()
    wrappers = []
    expect((fetchMock.mock.calls.at(-1)![1].signal as AbortSignal).aborted).toBe(true)
  })

  it.each([401, 403, 404])('shows safe access guidance for status %s', async (statusCode) => {
    fetchMock.mockRejectedValueOnce({ statusCode })
    const wrapper = await mountSuspended(ConversationMute, { props: { threadId: 7 } })
    wrappers.push(wrapper)
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('no longer have access')
    expect(wrapper.find('button').exists()).toBe(false)
  })
})
