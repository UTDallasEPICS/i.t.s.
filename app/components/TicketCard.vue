<script setup lang="ts">
  import { updateTicketSchema } from '#shared/tickets'
  import type { TicketDetail } from '../types/ticket'

  const props = defineProps<{ ticketId: number, showChatAction?: boolean }>()
  const {
    data: ticket,
    status,
    error,
    refresh,
  } = await useFetch<TicketDetail>(() => `/api/tickets/${props.ticketId}`)
  const editing = ref(false)
  const saving = ref(false)
  const saveError = ref('')
  const saved = ref(false)
  const openingChat = ref(false)
  const chatError = ref('')
  const draft = reactive({ title: '', description: '' })

  async function openChat() {
    if (openingChat.value) return
    openingChat.value = true
    chatError.value = ''
    const id = props.ticketId
    try {
      const result = await $fetch<{ threadId: number }>(`/api/tickets/${id}/chat`, { method: 'POST' })
      if (props.ticketId === id) await navigateTo(`/chat/${result.threadId}`)
    } catch {
      if (props.ticketId === id) chatError.value = 'Could not open the conversation. Please try again.'
    } finally {
      openingChat.value = false
    }
  }

  function startEditing() {
    if (!ticket.value?.canEdit) return
    draft.title = ticket.value.title
    draft.description = ticket.value.description
    saveError.value = ''
    saved.value = false
    editing.value = true
  }

  async function save() {
    if (saving.value || !ticket.value?.canEdit) return
    const result = updateTicketSchema.safeParse(draft)
    if (!result.success) return
    saving.value = true
    saveError.value = ''
    try {
      ticket.value = await $fetch<TicketDetail>(`/api/tickets/${props.ticketId}`, {
        method: 'PATCH',
        body: result.data,
      })
      editing.value = false
      saved.value = true
    } catch {
      saveError.value =
        'We could not save your changes. Your draft is still here. Only your own open tickets can be edited.'
    } finally {
      saving.value = false
    }
  }

  watch(
    () => props.ticketId,
    () => {
      editing.value = false
      saved.value = false
      saveError.value = ''
      chatError.value = ''
    }
  )
</script>

<template>
  <div class="min-w-0">
    <div class="mb-4 flex justify-end">
      <UButton variant="outline" :disabled="status === 'pending' || editing" @click="refresh()"
        >Refresh</UButton
      >
    </div>
    <p v-if="status === 'pending' || status === 'idle'" role="status">Loading ticket…</p>
    <TicketLoadError v-else-if="error" :status-code="error.statusCode" @retry="refresh()" />
    <UCard v-else-if="ticket">
      <template #header>
        <div class="space-y-3">
          <p class="text-muted">Ticket #{{ ticket.id }} · {{ ticket.projectName }}</p>
          <h1 class="text-2xl font-bold break-words">{{ ticket.title }}</h1>
          <div class="flex items-center justify-between gap-4">
            <TicketStatusBadge :status="ticket.status" />
            <TicketStatusControl
              v-if="ticket.canUpdateStatus"
              :key="ticket.id"
              :ticket="ticket"
              @updated="ticket = $event"
            />
            <UButton v-if="ticket.canEdit && !editing" variant="outline" @click="startEditing"
              >Edit ticket</UButton
            >
          </div>
        </div>
      </template>
      <div class="space-y-6">
        <div v-if="showChatAction" class="space-y-2">
          <UButton :loading="openingChat" :disabled="openingChat" icon="i-lucide-messages-square" @click="openChat">
            {{ ticket.chatThreadId === null ? 'Create chat' : ticket.isChatMember ? 'Open chat' : 'Join chat' }}
          </UButton>
          <p v-if="chatError" role="alert" class="text-error text-sm">{{ chatError }}</p>
        </div>
        <p v-if="saved" role="status">Changes saved.</p>
        <UForm
          v-if="editing"
          :schema="updateTicketSchema"
          :state="draft"
          :disabled="saving"
          class="space-y-4"
          @submit="save"
        >
          <UAlert
            v-if="saveError"
            role="alert"
            color="error"
            title="Unable to save ticket"
            :description="saveError"
          />
          <UFormField name="title" label="Title" required
            ><UInput v-model="draft.title" class="w-full"
          /></UFormField>
          <UFormField name="description" label="Description" required
            ><UTextarea v-model="draft.description" :rows="6" class="w-full"
          /></UFormField>
          <div class="flex gap-3">
            <UButton type="submit" :disabled="saving">{{
              saving ? 'Saving…' : 'Save changes'
            }}</UButton>
            <UButton variant="ghost" :disabled="saving" @click="editing = false">Cancel</UButton>
          </div>
        </UForm>
        <p v-else class="break-words whitespace-pre-wrap">{{ ticket.description }}</p>
        <dl class="space-y-3 text-sm">
          <div>
            <dt class="font-semibold">Submitted by</dt>
            <dd>{{ ticket.submitterName ?? 'Unavailable' }}</dd>
          </div>
          <div>
            <dt class="font-semibold">Created (UTC)</dt>
            <dd>
              <time :datetime="ticket.timestamp">{{
                ticket.timestamp.replace('T', ' ').replace(/\.\d+Z$/, ' UTC')
              }}</time>
            </dd>
          </div>
          <div>
            <dt class="font-semibold">GitHub issue</dt>
            <dd>
              <a
                v-if="ticket.githubIssueUrl"
                :href="ticket.githubIssueUrl"
                target="_blank"
                rel="noopener noreferrer"
                class="text-primary underline"
                >Issue #{{ ticket.githubIssueId }}</a
              >
              <span v-else>{{ ticket.githubIssueId ?? 'Not linked yet' }}</span>
            </dd>
          </div>
        </dl>
      </div>
    </UCard>
  </div>
</template>
