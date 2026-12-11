<script setup lang="ts">
import { onMounted, onScopeDispose, ref, watch } from 'vue'

const props = defineProps<{ threadId: number }>()
const muted = ref(false)
const loading = ref(true)
const saving = ref(false)
const error = ref('')
const inaccessible = ref(false)
let controller: AbortController | undefined
let generation = 0

function reportError(cause: unknown, action: string) {
  const status = (cause as { statusCode?: number; status?: number }).statusCode
    ?? (cause as { status?: number }).status
  inaccessible.value = status === 401 || status === 403 || status === 404
  error.value = inaccessible.value
    ? 'Notification settings are unavailable. You may no longer have access to this conversation.'
    : `Could not ${action} notification settings. Please try again.`
}

async function load(options: { silent?: boolean } = {}) {
  controller?.abort()
  controller = new AbortController()
  const signal = controller.signal
  const version = ++generation
  // A silent refresh keeps the current button visible instead of flashing a loader.
  if (!options.silent) {
    loading.value = true
    error.value = ''
    inaccessible.value = false
    muted.value = false
  }
  saving.value = false
  try {
    const result = await $fetch<{ muted: boolean }>(`/api/chat/threads/${props.threadId}/mute`, { signal })
    if (version === generation) {
      muted.value = result.muted
      error.value = ''
      inaccessible.value = false
    }
  } catch (cause) {
    if (version === generation && !options.silent) reportError(cause, 'load')
  } finally {
    if (version === generation) loading.value = false
  }
}

async function toggle() {
  if (loading.value || saving.value || inaccessible.value) return
  // Supersede any silent refresh still in flight.
  const version = ++generation
  saving.value = true
  error.value = ''
  try {
    const result = await $fetch<{ muted: boolean }>(`/api/chat/threads/${props.threadId}/mute`, {
      method: 'PUT',
      body: { muted: !muted.value },
      signal: controller?.signal,
    })
    if (version === generation) muted.value = result.muted
  } catch (cause) {
    if (version === generation) reportError(cause, 'save')
  } finally {
    if (version === generation) saving.value = false
  }
}

function refreshOnFocus() {
  if (!loading.value && !saving.value) void load({ silent: true })
}

onMounted(() => {
  void load()
  window.addEventListener('focus', refreshOnFocus)
})
watch(() => props.threadId, () => load(), { flush: 'sync' })
onScopeDispose(() => {
  generation++
  controller?.abort()
  window.removeEventListener('focus', refreshOnFocus)
})
</script>

<template>
  <div class="space-y-1 text-sm">
    <p class="text-muted">Mute stops desktop notifications for this conversation on all your devices. Unread messages are unchanged.</p>
    <p v-if="loading" role="status">Loading notification settings…</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <UButton v-if="!loading && !inaccessible && !error" type="button" color="neutral" variant="soft" :loading="saving" :aria-pressed="muted" @click="toggle">
      {{ muted ? 'Unmute conversation' : 'Mute conversation' }}
    </UButton>
    <UButton v-if="error && !inaccessible" type="button" color="neutral" variant="ghost" @click="load()">Retry notification settings</UButton>
  </div>
</template>
