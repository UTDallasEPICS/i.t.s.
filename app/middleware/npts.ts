import { isAdminRole } from '#shared/utils/roles'
import { authClient } from '../utils/auth-client'

export default defineNuxtRouteMiddleware(async () => {
  // Read the role off the session user that Better Auth returns (orgId is
  // declared as an additional field in server/utils/auth.ts).
  const { data: session } = await authClient.useSession(useFetch)

  if (!isAdminRole(session.value?.user?.orgId)) {
    return navigateTo('/')
  }
})
