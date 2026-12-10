<script setup lang="ts">
  definePageMeta({
    middleware: 'npts',
  })

  // Fetch all projects from the Admin API
  const { data: projects, status, error, refresh } = await useFetch('/api/npts/projects')
  const { data: organizations, refresh: refreshOrganizations } =
    await useFetch('/api/organizations')
  const { data: users, refresh: refreshUsers } = await useFetch('/api/users')
  // Refresh all data used by project management and search
  async function refreshAll() {
    await Promise.all([refresh(), refreshOrganizations(), refreshUsers()])
  }
  const searchQuery = ref('')
  const searchOpen = ref(false)
  // Close the search dropdown when focus leaves the search box and its results
  const searchContainer = ref<HTMLElement | null>(null)
  function onSearchFocusOut(event: FocusEvent) {
    if (!searchContainer.value?.contains(event.relatedTarget as Node | null)) {
      searchOpen.value = false
    }
  }
  const searchResults = computed(() => {
    const query = searchQuery.value.trim().toLowerCase()

    if (!query) return []

    return (projects.value ?? []).filter((project) => {
      // Match project name
      const matchesProject = project.name.toLowerCase().includes(query)

      // Match the attached organization
      const matchesOrganization = (organizations.value ?? []).some(
        (org) => org.id === project.projectPartnerId && org.name.toLowerCase().includes(query)
      )

      // Match active partners belonging to the attached organization
      const matchesPartner = (users.value ?? []).some(
        (user) =>
          user.orgId === project.projectPartnerId &&
          !user.isArchived &&
          user.name?.toLowerCase().includes(query)
      )

      return matchesProject || matchesOrganization || matchesPartner
    })
  })

  // Controls whether the project creation modal is open
  const showCreateModal = ref(false)
  // Track the project being edited
  const selectedProjectId = ref<number | null>(null)
  const showEditModal = ref(false)

  // Open the edit modal for the selected project
  function openEditModal(projectId: number) {
    selectedProjectId.value = projectId
    showEditModal.value = true
  }
  // Open the selected project and reset the search
  function selectSearchResult(projectId: number) {
    openEditModal(projectId)
    searchOpen.value = false
    searchQuery.value = ''
  }
  // Close the modal and refresh all data
  async function handleProjectCreated() {
    showCreateModal.value = false
    await refreshAll()
  }

  // Close the edit modal and refresh all data
  async function handleProjectUpdated() {
    showEditModal.value = false
    await refreshAll()
  }
</script>

<template>
  <UContainer class="py-10">
    <!-- Navigation -->
    <UButton to="/admin" variant="link" class="mb-4"> Back to admin dashboard </UButton>

    <!-- Page header -->
    <div class="mb-8 flex flex-wrap items-center justify-between gap-4">
      <div>
        <h1 class="text-3xl font-bold">Projects</h1>
        <p class="text-muted mt-2">Manage projects and their configurations.</p>
      </div>

      <div class="flex gap-3">
        <UButton variant="outline" :disabled="status === 'pending'" @click="refreshAll()">
          Refresh
        </UButton>

        <UButton icon="i-lucide-plus" @click="showCreateModal = true"> New Project </UButton>
      </div>
    </div>

    <!-- Project Search -->
    <div ref="searchContainer" class="relative mb-6" @focusout="onSearchFocusOut">
      <UInput
        v-model="searchQuery"
        icon="i-lucide-search"
        placeholder="Search by project, organization, or partner name..."
        size="lg"
        class="w-full"
        @focus="searchOpen = true"
        @input="searchOpen = true"
        @keydown.esc="searchOpen = false"
      />

      <!-- Search Results -->
      <div
        v-if="searchOpen && searchQuery.trim()"
        class="border-default bg-default absolute z-20 mt-2 w-full rounded-lg border shadow-lg"
      >
        <div v-if="searchResults.length === 0" class="text-muted p-4 text-sm">
          No matching projects found.
        </div>

        <div v-else class="max-h-80 overflow-y-auto">
          <button
            v-for="project in searchResults"
            :key="project.id"
            type="button"
            class="border-default hover:bg-elevated flex w-full cursor-pointer items-center gap-3 border-b p-4 text-left last:border-b-0"
            @click="selectSearchResult(project.id)"
          >
            <UIcon name="i-lucide-folder" class="text-muted size-5" />

            <span class="flex-1 font-medium">
              {{ project.name }}
            </span>

            <UIcon name="i-lucide-chevron-right" class="text-muted size-4" />
          </button>
        </div>
      </div>
    </div>
    <!-- Loading and error states -->
    <p v-if="status === 'pending' || status === 'idle'">Loading projects...</p>

    <p v-else-if="error" class="text-red-500">Failed to load projects.</p>

    <!-- Empty state -->
    <p v-else-if="!projects?.length">No projects found.</p>

    <!-- Project list -->
    <div v-else class="space-y-4">
      <UCard v-for="project in projects" :key="project.id">
        <div class="flex items-center justify-between gap-4">
          <h2 class="text-lg font-semibold">
            {{ project.name }}
          </h2>

          <UButton
            icon="i-lucide-pencil"
            variant="outline"
            size="sm"
            @click="openEditModal(project.id)"
          >
            Edit
          </UButton>
        </div>

        <p class="text-muted mt-2 text-sm">GitHub: {{ project.githubRepo }}</p>

        <p class="text-muted text-sm">Staging: {{ project.stageUrl ?? 'Not configured' }}</p>

        <p class="text-muted text-sm">Production: {{ project.prodUrl ?? 'Not configured' }}</p>

        <p class="text-muted text-sm">
          NPTS subdomain: {{ project.subdomain ?? 'Not configured' }}
        </p>
      </UCard>
    </div>
    <UModal v-model:open="showCreateModal" title="Create Project">
      <template #body>
        <ProjectsProjectForm @created="handleProjectCreated" />
      </template>
    </UModal>
    <UModal v-model:open="showEditModal" title="Edit Project">
      <template #body>
        <ProjectsProjectEditForm
          v-if="selectedProjectId !== null"
          :project-id="selectedProjectId"
          @updated="handleProjectUpdated"
        />
      </template>
    </UModal>
  </UContainer>
</template>
