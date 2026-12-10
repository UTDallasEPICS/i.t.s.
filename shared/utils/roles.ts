// The single definition of \"is this user an admin?\". orgId is null for NPTS
// (admin) users and set for partner users, so the rule is one comparison.
//
// Shared by the server (server/utils/authorization.ts) and the client
// (session user in app.vue, app/middleware/npts.ts) so both sides agree.
// An undefined orgId means the session user was not hydrated: treat as
// non-admin rather than accidentally granting admin.
export function isAdminRole(orgId: string | null | undefined): boolean {
  return orgId === null
}
