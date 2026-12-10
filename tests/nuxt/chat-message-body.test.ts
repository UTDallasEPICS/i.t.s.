// @vitest-environment nuxt
import { describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ChatMessageBody from '../../app/components/chat/ChatMessageBody.vue'

describe('ChatMessageBody', () => {
  it('renders links as safe anchors and leaves other text alone', async () => {
    const wrapper = await mountSuspended(ChatMessageBody, {
      props: { text: 'spec: https://example.com/design and <b>not html</b>' },
    })

    const anchors = wrapper.findAll('a')
    expect(anchors).toHaveLength(1)
    expect(anchors[0]!.attributes('href')).toBe('https://example.com/design')
    expect(anchors[0]!.attributes('target')).toBe('_blank')
    expect(anchors[0]!.attributes('rel')).toBe('noopener noreferrer nofollow')
    expect(wrapper.find('b').exists()).toBe(false)
    expect(wrapper.text()).toContain('<b>not html</b>')
  })

  it('never turns a non-http scheme into a link', async () => {
    const wrapper = await mountSuspended(ChatMessageBody, {
      props: { text: 'javascript:alert(1)' },
    })

    expect(wrapper.findAll('a')).toHaveLength(0)
  })
})
