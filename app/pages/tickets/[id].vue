<script setup lang="ts">
  const route = useRoute()
  const ticketId = computed(() => Number(route.params.id))
</script>

<template>
  <UContainer class="max-w-3xl py-10">
    <UButton to="/tickets" variant="link" class="mb-6">Back to tickets</UButton>
    <TicketCard :ticket-id="ticketId" show-chat-action />
  </UContainer>
</template>
