// @vitest-environment nuxt
//
// A component test for the application shell (app/app.vue). It renders the real
// component in the Nuxt environment, stubs out page routing, and proves the
// always-present pieces of the shell work: the brand link points home, the
// navigation buttons are present, role-gated buttons hide/show correctly, and
// the theme toggle is reachable by assistive technology.
//
// The shell renders identity and role straight off the Better Auth session
// (see the `orgId` additional field in server/utils/auth.ts), so this test
// stubs the auth client and nothing else: no /api/me request, no database,
// no env file, no email, no browser.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import App from '../../app/app.vue'

const { useSessionMock, signOutMock } = vi.hoisted(() => ({
  useSessionMock: vi.fn(),
  signOutMock: vi.fn(),
}))

// Both the shell and the global auth middleware read the session, so stubbing
// the auth client covers both call sites.
vi.mock('../../app/utils/auth-client', () => ({
  authClient: {
    useSession: useSessionMock,
    signOut: signOutMock,
  },
}))

interface SessionOptions {
  /** null means an NPTS admin; a string means a partner in that org. */
  orgId?: string | null
  image?: string | null
  signedIn?: boolean
}

// Mirrors what `await authClient.useSession(useFetch)` resolves to: the session
// payload plus isPending/error. `orgId` rides along on the user.
function sessionState(options: SessionOptions = {}) {
  const { orgId = null, image = 'users/user-1/images/profile', signedIn = true } = options

  return {
    data: ref(
      signedIn
        ? {
            user: {
              id: 'user-1',
              name: 'Test User',
              email: 'user@example.com',
              image,
              orgId,
            },
          }
        : null,
    ),
    isPending: false,
    error: ref(null),
  }
}

beforeEach(() => {
  useSessionMock.mockReset().mockResolvedValue(sessionState())
})

afterEach(() => {
  vi.restoreAllMocks()
})

function hrefs(wrapper: ReturnType<typeof mountSuspended>) {
  return wrapper.findAll('a').map(
    (anchor: { attributes: (name: string) => string | undefined }) =>
      anchor.attributes('href'),
  )
}

async function mountShell(options: SessionOptions = {}) {
  useSessionMock.mockResolvedValue(sessionState(options))
  const wrapper = await mountSuspended(App, {
    global: { stubs: { NuxtPage: true } },
  })
  await flushPromises()
  return wrapper
}

describe('application shell (app.vue)', () => {
  it('links the brand to the home route', async () => {
    // Act: mount the shell, stubbing <NuxtPage /> so no page/route is loaded.
    const wrapper = await mountShell()

    // Assert: the brand link shows "ITS" and targets "/".
    const brandLink = wrapper.get('a[href="/"]')
    expect(brandLink.text()).toContain('ITS')
    expect(brandLink.attributes('href')).toBe('/')
  })

  it('exposes an accessible "Toggle Theme" control', async () => {
    // Act
    const wrapper = await mountShell()

    // Assert: the theme toggle is present and labelled for screen readers.
    const toggle = wrapper.find('[aria-label="Toggle Theme"]')
    expect(toggle.exists()).toBe(true)
  })

  it('renders navigation buttons for tickets in the top bar', async () => {
    // Act
    const wrapper = await mountShell()

    // Assert: the ticket navigation lives in the top bar, not the dashboard
    // page. Order is asserted where the ordering is decided, not here.
    expect(hrefs(wrapper)).toContain('/chat')
    expect(hrefs(wrapper)).toContain('/tickets')
    expect(hrefs(wrapper)).toContain('/tickets/new')
  })

  it('hides ticket navigation until the user is authenticated', async () => {
    // Act: no session yet, so there is no user to gate on.
    const wrapper = await mountShell({ signedIn: false })

    // Assert: no ticket navigation while unauthenticated.
    expect(wrapper.find('a[href="/tickets"]').exists()).toBe(false)
    expect(wrapper.find('a[href="/chat"]').exists()).toBe(false)
    expect(wrapper.find('a[href="/tickets/new"]').exists()).toBe(false)
  })

  it('hides "Manage users" from non-admin users', async () => {
    // Act: a partner user has an orgId, so they are not an admin.
    const wrapper = await mountShell({ orgId: 'org-a' })

    // Assert: no admin-only button in the shell.
    expect(hrefs(wrapper)).not.toContain('/admin')
    expect(wrapper.text()).not.toContain('Manage users')
  })

  it('shows "Manage users" to admin users', async () => {
    // Act: an NPTS user has a null orgId on the session user, so they are admin.
    const wrapper = await mountShell({ orgId: null })

    // Assert
    expect(hrefs(wrapper)).toContain('/admin')
    expect(wrapper.get('a[href="/admin"]').text()).toBe('Manage users')
  })

  it('renders the account menu button with the profile picture and a chevron', async () => {
    // Act
    const wrapper = await mountShell({ image: 'users/user-1/images/profile' })

    // Assert: the button shows the user's profile picture.
    const avatar = wrapper.find('img[src*="/api/users/user-1/profile"]')
    expect(avatar.exists()).toBe(true)
    expect(avatar.element.closest('button')).not.toBeNull()

    // Assert: the button carries a chevron to signal it opens a dropdown.
    const chevron = wrapper.find('[class*="i-heroicons:chevron-down"]')
    expect(chevron.exists()).toBe(true)
    expect(chevron.element.closest('button')).toBe(avatar.element.closest('button'))
  })

  it('renders the account menu button with initials when no profile picture is set', async () => {
    // Act
    const wrapper = await mountShell({ image: null })

    // Assert: no profile image URL, but the account button (avatar + chevron)
    // still renders so the user can still open the account menu.
    expect(wrapper.find('img[src*="/api/users/user-1/profile"]').exists()).toBe(false)
    const accountButton = wrapper
      .find('[class*="i-heroicons:chevron-down"]')
      .element.closest('button')
    expect(accountButton).not.toBeNull()
    expect(accountButton!.getAttribute('aria-label')).toBe('Account')
  })

  it('renders both theme icons so the system preference still shows one', async () => {
    // Arrange: the default color-mode preference is "system". During SSR that
    // value is the string "system", not the resolved light/dark scheme.
    const wrapper = await mountSuspended(App, {
      global: { stubs: { NuxtPage: true } },
    })

    // Assert: sun and moon are both in the toggle. CSS shows the one that
    // matches the .dark class, including when the preference is system.
    const toggle = wrapper.get('[aria-label="Toggle Theme"]')
    const html = toggle.html()
    expect(html).toContain('i-heroicons:moon-20-solid')
    expect(html).toContain('i-heroicons:sun-20-solid')
  })
})
