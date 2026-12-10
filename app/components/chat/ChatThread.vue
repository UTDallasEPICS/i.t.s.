<script setup lang="ts">
  import { computed, nextTick, onMounted, ref, watch } from 'vue'
  import ChatMessageBody from './ChatMessageBody.vue'
  import MessageInput from './MessageInput.vue'
  import { CHAT_MESSAGE_MAX_LENGTH } from '#shared/chat-limits'
  import { useChatThread } from '../../composables/useChatThread'
  import { useChatDraft } from '../../composables/useChatDraft'
  import type { ChatAdapter } from '../../types/chat'

  /**
   * Reusable thread UI. It knows nothing about ITS auth or routing: everything
   * data-shaped arrives through `adapter`, which is what lets the partner widget
   * (#7) reuse this component with token auth.
   *
   * `adapter` is expected to be stable for the life of the component. Render one
   * instance per thread (`:key="threadId"`) so changing threads also resets state
   * and closes the previous socket.
   */
  const props = defineProps<{
    adapter: ChatAdapter
    /** Highlights the signed-in user's own messages. */
    currentUserId?: string
    threadId?: number
    /** Optional userId -> display name map; ids are shown when a name is missing. */
    authorNames?: Record<string, string>
    title?: string
    readOnly?: boolean
  }>()

  const {
    messages,
    loadState,
    loadError,
    sendError,
    sending,
    connection,
    hasMore,
    loadingOlder,
    start,
    retry,
    loadOlder,
    sendMessage,
  } = useChatThread(props.adapter)

  const draft = useChatDraft(() => props.currentUserId, () => props.threadId)
  const list = ref<HTMLElement | null>(null)
  const following = ref(true)
  const unseenMessages = ref(false)

  function trackScroll() {
    const element = list.value
    if (!element) return
    following.value = element.scrollHeight - element.clientHeight - element.scrollTop <= 48
    if (following.value) unseenMessages.value = false
  }

  async function scrollToLatest() {
    following.value = true
    unseenMessages.value = false
    await nextTick()
    if (list.value) list.value.scrollTop = list.value.scrollHeight
  }

  async function loadOlderMessages() {
    const element = list.value
    const previousHeight = element?.scrollHeight ?? 0
    const previousTop = element?.scrollTop ?? 0

    following.value = false
    if (!(await loadOlder())) return

    await nextTick()
    if (element) element.scrollTop = element.scrollHeight - previousHeight + previousTop
  }

  const canSend = computed(
    () => draft.value.trim().length > 0 && draft.value.length <= CHAT_MESSAGE_MAX_LENGTH && !sending.value && loadState.value === 'ready'
  )

  const connectionLabel = computed(() => {
    switch (connection.value) {
      case 'connecting':
        return 'Connecting…'
      case 'live':
        return 'Live'
      case 'reconnecting':
        return 'Reconnecting…'
      default:
        return 'Live updates unavailable'
    }
  })

  onMounted(() => {
    void start()
  })

  watch(loadState, (state) => {
    if (state === 'ready') void scrollToLatest()
  })

  watch(
    () => messages.value.length,
    async () => {
      if (loadingOlder.value) return
      if (following.value) await scrollToLatest()
      else unseenMessages.value = true
    }
  )

  function authorName(userId: string) {
    return props.authorNames?.[userId] ?? userId
  }

  function formatTimestamp(createdAt: string) {
    const date = new Date(createdAt)
    if (Number.isNaN(date.getTime())) return ''
    return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  }

  async function submit() {
    if (!canSend.value) return
    const submitted = draft.value
    if (await sendMessage(submitted)) {
      if (draft.value === submitted) draft.value = ''
      await scrollToLatest()
    }
  }

  function onComposerKeydown(event: KeyboardEvent) {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return
    event.preventDefault()
    void submit()
  }
</script>

<template>
  <section
    class="flex h-full min-h-0 flex-col rounded-lg border border-gray-200 dark:border-gray-800"
    aria-label="Conversation"
  >
    <header
      class="flex items-center justify-between gap-3 border-b border-gray-200 px-4 py-3 dark:border-gray-800"
    >
      <h2 class="text-base font-semibold">{{ title ?? 'Conversation' }}</h2>
      <p v-if="adapter.subscribe" role="status" class="text-muted text-xs">
        {{ connectionLabel }}
      </p>
    </header>

    <div
      ref="list"
      class="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4"
      role="log"
      aria-label="Messages"
      @scroll="trackScroll"
    >
      <p
        v-if="loadState === 'loading' || loadState === 'idle'"
        role="status"
        class="text-muted text-sm"
      >
        Loading messages…
      </p>

      <template v-else-if="loadState === 'error'">
        <UAlert
          role="alert"
          color="error"
          variant="soft"
          class="text-red-800 dark:text-red-200"
          title="Unable to load messages"
          :description="loadError"
        />
        <UButton variant="soft" @click="retry()">Try again</UButton>
      </template>

      <template v-else>
        <div v-if="hasMore" class="flex justify-center pb-2">
          <UButton variant="soft" size="sm" :loading="loadingOlder" @click="loadOlderMessages">
            Load older messages
          </UButton>
        </div>

        <p v-if="messages.length === 0" role="status" class="text-muted text-sm">
          No messages yet. Say hello.
        </p>

        <ul v-else class="space-y-3">
        <li
          v-for="message in messages"
          :key="message.id"
          class="max-w-[85%] rounded-lg px-3 py-2"
          :class="
            message.userId === currentUserId
              ? 'bg-primary-50 dark:bg-primary-950 ml-auto'
              : 'bg-gray-100 dark:bg-gray-800'
          "
        >
          <p class="text-xs font-medium">{{ authorName(message.userId) }}</p>
          <ChatMessageBody :text="message.plainTextBody" />
          <p class="text-muted mt-1 text-right text-[11px]">
            {{ formatTimestamp(message.createdAt) }}
          </p>
          </li>
        </ul>
      </template>
    </div>

    <div v-if="unseenMessages" class="flex justify-center border-t border-gray-200 py-2 dark:border-gray-800">
      <UButton variant="soft" size="sm" @click="scrollToLatest">New messages ↓</UButton>
    </div>

    <form
      class="space-y-2 border-t border-gray-200 dark:border-gray-800"
      @submit.prevent="submit"
    >
      <UAlert
        v-if="sendError"
        role="alert"
        color="error"
        variant="soft"
        class="text-red-800 dark:text-red-200"
        title="Unable to send message"
        :description="sendError"
      />
      <div v-if="readOnly" class="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <p class="text-muted text-sm">Join this conversation to send and receive messages.</p>
        <slot name="read-only-action" />
      </div>
      <template v-else>
      <MessageInput v-model="draft" :disabled="loadState !== 'ready'" @keydown="onComposerKeydown">
        <UButton
          type="submit" icon="i-lucide-arrow-up" :loading="sending" :disabled="!canSend"
          :aria-label="sending ? 'Sending message' : 'Send message'"
          class="absolute right-2 bottom-2"
        />
      </MessageInput>
      </template>
    </form>
  </section>
</template>
