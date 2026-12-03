import { createAuthClient } from 'better-auth/vue'
import { emailOTPClient, inferAdditionalFields } from 'better-auth/client/plugins'
import type { auth } from '~~/server/utils/auth'

// `inferAdditionalFields` teaches the client that the session user carries
// `orgId` (declared in server/utils/auth.ts), so `session.user.orgId` is typed
// without hand-maintaining a duplicate interface here.
export const authClient = createAuthClient({
  plugins: [emailOTPClient(), inferAdditionalFields<typeof auth>()],
})
