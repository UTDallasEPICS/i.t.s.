<script setup lang="ts">
import { useDesktopNotifications } from '../../composables/useDesktopNotifications'

const { supported, enabled, permission, requesting, unavailable, invite, enable, disable, dismiss } = useDesktopNotifications()
</script>

<template>
  <section aria-label="Desktop notifications" class="mb-5 space-y-3 text-sm">
    <div v-if="invite" class="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-gray-50 p-4 dark:bg-gray-800">
      <div>
        <p class="font-medium">Get desktop notifications for new messages</p>
        <p class="text-muted">Message text may appear in OS notifications. Only works while an ITS page is open.</p>
      </div>
      <div class="flex gap-2">
        <UButton type="button" :loading="requesting" @click="enable">Enable desktop notifications</UButton>
        <UButton type="button" color="neutral" variant="ghost" @click="dismiss">Not now</UButton>
      </div>
    </div>
    <details>
      <summary class="cursor-pointer rounded font-medium focus-visible:outline-2 focus-visible:outline-offset-2">Desktop notification settings</summary>
      <div class="mt-3 space-y-2">
        <p>Applies only to this browser/profile on this device, independently of your email settings.</p>
        <p>Message text may appear in OS notifications. An ITS page must remain open. Sound depends on browser/OS settings and Do Not Disturb; it is not guaranteed.</p>
        <p v-if="!supported || unavailable" role="status">Desktop notifications are unavailable in this browser. Try a supported desktop browser with notifications, browser storage, and Web Locks enabled.</p>
        <p v-else-if="permission === 'denied'" role="status">Notifications are blocked. Allow notifications for ITS in your browser's site settings, then return here. We will not ask again automatically.</p>
        <p v-else role="status">Desktop notifications are {{ enabled && permission === 'granted' ? 'on' : 'off' }}.</p>
        <UButton v-if="enabled" type="button" color="neutral" variant="soft" @click="disable">Turn off desktop notifications</UButton>
        <UButton v-else-if="supported && !unavailable && permission !== 'denied'" type="button" :loading="requesting" @click="enable">Enable desktop notifications</UButton>
      </div>
    </details>
  </section>
</template>
