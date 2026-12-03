import { eq } from 'drizzle-orm'
import { db } from './db'
import { user, project } from '../db/schema'
import { isAdminRole } from '#shared/utils/roles'

// orgId is null for admin users. The rule itself lives in shared/ so the
// client can apply the same check to the session user.
export function isAdmin(orgId: string | null): orgId is null {
  return isAdminRole(orgId)
}

export async function getUserOrgId(userId: string) {
  const [foundUser] = await db.select({ orgId: user.orgId }).from(user).where(eq(user.id, userId))
  if (!foundUser) {
    throw createError({
      statusCode: 403,
      statusMessage: 'User does not have project access',
    })
  }

  return foundUser.orgId
}

export async function requireAdmin(userId: string) {
  const orgId = await getUserOrgId(userId)
  if (!isAdmin(orgId)) {
    throw createError({
      statusCode: 403,
      statusMessage: 'Forbidden',
    })
  }
}

export async function requireProjectAccess(userId: string, projectId: number) {
  const orgId = await getUserOrgId(userId)

  const [foundProject] = await db
    .select({ projectPartnerId: project.projectPartnerId })
    .from(project)
    .where(eq(project.id, projectId))

  if (!foundProject) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Project not found',
    })
  }
  if (isAdmin(orgId)) {
    return
  }
  if (orgId !== foundProject.projectPartnerId) {
    throw createError({
      statusCode: 403,
      statusMessage: 'Forbidden',
    })
  }
}
