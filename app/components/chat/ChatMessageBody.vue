<script setup lang="ts">
  import { computed } from 'vue'
  import { linkifyChatMessage } from '#shared/chat-linkify'

  /**
   * Renders a stored plain-text message with its links turned into anchors at
   * render time. Rendering is segment-based (never `v-html`), so message text
   * stays inert no matter what a sender typed.
   */
  const props = defineProps<{ text: string }>()

  const segments = computed(() => linkifyChatMessage(props.text))
</script>

<template>
  <p class="text-sm break-words whitespace-pre-wrap">
    <template v-for="(segment, index) in segments" :key="index">
      <a
        v-if="segment.type === 'link'" :href="segment.href" target="_blank" rel="noopener noreferrer nofollow"
        class="underline decoration-1 underline-offset-2"
      >{{ segment.text }}</a>
      <template v-else>{{ segment.text }}</template>
    </template>
  </p>
</template>
