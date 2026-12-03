import { and, eq, isNull, or } from 'drizzle-orm'
import { createError, defineEventHandler, getRouterParam } from 'h3'
import { organization, project, user } from '~~/server/db/schema'
import { requireThreadAccess } from '~~/server/utils/chat/access'
import { db } from '~~/server/utils/db'
import { requireUser } from '~~/server/utils/session'

export default defineEventHandler(async (event) => {
  const currentUser = requireUser(event)
  const id = Number(getRouterParam(event, 'threadId'))
  if (!Number.isSafeInteger(id) || id <= 0) throw createError({ statusCode: 400, statusMessage: 'Invalid thread id' })
  const thread = await requireThreadAccess(currentUser.id, id)
  const selectedProject = db.select().from(project).where(eq(project.id, thread.projectId)).get()
  if (!selectedProject) throw createError({ statusCode: 404, statusMessage: 'Project not found' })
  return db.select({ id: user.id, name: user.name, email: user.email, orgId: user.orgId, organizationName: organization.name })
    .from(user).leftJoin(organization, eq(user.orgId, organization.id))
    .where(and(eq(user.isArchived, false), or(isNull(user.orgId), eq(user.orgId, selectedProject.projectPartnerId)))).all()
})
