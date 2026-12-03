// @vitest-environment nuxt
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import ParticipantsPanel from '../../app/components/chat/ParticipantsPanel.vue'
import PeoplePicker from '../../app/components/chat/PeoplePicker.vue'

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }))
mockNuxtImport('$fetch', () => fetchMock)

afterEach(() => { fetchMock.mockReset() })

describe('conversation participants panel', () => {
  it('lists participants and adds selected eligible people', async () => {
    fetchMock.mockResolvedValueOnce([
      { id: 'a', name: 'Ada', email: 'a@example.com', orgId: 'org', organizationName: 'Partner' },
      { id: 'b', name: 'Bea', email: 'b@example.com', orgId: null, organizationName: null },
    ]).mockResolvedValueOnce({ added: ['b'] })
    const wrapper = await mountSuspended(ParticipantsPanel, { props: { threadId: 1, isMember: true, closed: false, members: [{ id: 'a', name: 'Ada', organizationName: 'Partner' }] } })
    expect(wrapper.text()).toContain('Ada')
    await wrapper.findAll('button').find(button => button.text() === 'Add participants')!.trigger('click')
    await flushPromises()
    expect(wrapper.getComponent(PeoplePicker).props('people')).toEqual([{ id: 'b', name: 'Bea', email: 'b@example.com', orgId: null, organizationName: null }])
    wrapper.getComponent(PeoplePicker).vm.$emit('update:modelValue', ['b'])
    await flushPromises()
    await wrapper.findAll('button').find(button => button.text() === 'Add selected')!.trigger('click')
    await flushPromises()
    expect(fetchMock).toHaveBeenLastCalledWith('/api/chat/conversations/1/participants', { method: 'POST', body: { memberIds: ['b'] } })
    expect(wrapper.emitted('updated')).toHaveLength(1)
    wrapper.unmount()
  })

  it('does not offer adding participants to a preview', async () => {
    const wrapper = await mountSuspended(ParticipantsPanel, { props: { threadId: 1, isMember: false, closed: false, members: [] } })
    expect(wrapper.text()).not.toContain('Add participants')
    wrapper.unmount()
  })
})
