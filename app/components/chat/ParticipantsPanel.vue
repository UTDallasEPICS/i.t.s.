<script setup lang="ts">
import { computed, ref } from 'vue'
import type { ConversationMember, PersonView } from '#shared/types/chat'
import PeoplePicker from './PeoplePicker.vue'

const props = defineProps<{ threadId: number, members: ConversationMember[], isMember: boolean, closed: boolean }>()
const emit = defineEmits<{ updated: [] }>()
const choosing = ref(false)
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const people = ref<PersonView[]>([])
const selected = ref<string[]>([])
const available = computed(() => people.value.filter(person => !props.members.some(member => member.id === person.id)))

async function showPicker() {
  choosing.value = true
  loading.value = true
  error.value = ''
  try {
    people.value = await $fetch<PersonView[]>(`/api/chat/conversations/${props.threadId}/participants`)
  } catch {
    error.value = 'Could not load people. Please try again.'
  } finally {
    loading.value = false
  }
}

async function addParticipants() {
  if (saving.value || !selected.value.length) return
  saving.value = true
  error.value = ''
  try {
    await $fetch(`/api/chat/conversations/${props.threadId}/participants`, { method: 'POST', body: { memberIds: selected.value } })
    selected.value = []
    choosing.value = false
    emit('updated')
  } catch {
    error.value = 'Could not add participants. Please try again.'
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <section class="space-y-4" aria-label="Conversation participants">
    <h2 class="font-semibold">Participants</h2>
    <UButton v-if="isMember && !closed && !choosing" type="button" variant="outline" icon="i-lucide-user-plus" @click="showPicker">Add participants</UButton>
    <div v-if="choosing" class="space-y-3">
      <p v-if="loading" role="status" class="text-muted text-sm">Loading people…</p>
      <template v-else-if="!error || people.length">
        <PeoplePicker v-model="selected" :people="available" />
        <p v-if="!available.length" class="text-muted text-sm">No more people available to add.</p>
        <UButton :disabled="!selected.length || saving" :loading="saving" @click="addParticipants">Add selected</UButton>
      </template>
      <p v-if="error" role="alert" class="text-error text-sm">{{ error }}</p>
      <UButton v-if="error && !people.length" type="button" variant="soft" @click="showPicker">Try again</UButton>
      <UButton type="button" variant="ghost" :disabled="saving" @click="choosing = false">Cancel</UButton>
    </div>
    <ul class="space-y-3 text-sm">
      <li v-for="member in members" :key="member.id" class="break-words">
        <span class="font-medium">{{ member.name }}</span>
        <span class="text-muted block text-xs">{{ member.organizationName ?? 'NPTS' }}</span>
      </li>
    </ul>
  </section>
</template>
