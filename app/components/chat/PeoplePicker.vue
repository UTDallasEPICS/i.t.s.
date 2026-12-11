<script setup lang="ts">
import { computed } from 'vue'
import type { PersonView } from '#shared/types/chat'

const props = defineProps<{ people: PersonView[] }>()
const selected = defineModel<string[]>({ required: true })

const memberGroups = computed(() => {
  const groups = new Map<string, { label: string; people: PersonView[] }>()
  for (const person of props.people) {
    const key = person.orgId ?? ''
    if (!groups.has(key)) {
      groups.set(key, { label: person.organizationName ?? 'NPTS', people: [] })
    }
    groups.get(key)!.people.push(person)
  }
  return [...groups.entries()].map(([id, group]) => ({ id, ...group }))
})

const memberOptions = computed(() =>
  memberGroups.value.map((group) => [
    { label: group.label, value: '', description: '', type: 'label' as const },
    ...group.people.map((person) => ({
      label: person.name || person.email,
      value: person.id,
      description: person.email,
    })),
  ])
)

function toggleMemberGroup(group: { people: PersonView[] }) {
  const ids = group.people.map((person) => person.id)
  const selection = new Set(selected.value)
  if (ids.every((id) => selection.has(id))) {
    ids.forEach((id) => selection.delete(id))
  } else {
    ids.forEach((id) => selection.add(id))
  }
  selected.value = [...selection]
}

</script>

<template>
  <fieldset>
    <legend class="mb-2 text-sm font-medium">Members</legend>
    <USelectMenu
      v-model="selected" :items="memberOptions" value-key="value" multiple
      :filter-fields="['label', 'description']" placeholder="Select members" aria-label="Members"
      class="w-full" :search-input="{ placeholder: 'Search members by name or email' }" />
    <div v-if="memberGroups.length" class="mt-2 flex flex-wrap items-center gap-2">
      <UButton v-for="group in memberGroups" :key="group.id" type="button" color="neutral" variant="soft" size="xs" @click="toggleMemberGroup(group)">
        {{ group.people.every((person) => selected.includes(person.id)) ? 'Deselect' : 'Select' }} all {{ group.label }}
      </UButton>
    </div>
  </fieldset>
</template>
