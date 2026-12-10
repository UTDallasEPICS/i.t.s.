import { and, eq, inArray, isNull, or } from 'drizzle-orm'
import { createError, defineEventHandler, getRouterParam, readBody } from 'h3'
import { z } from 'zod'
import { chatThreadMembers, chatThreads, project, user } from '~~/server/db/schema'
import { requireAdmin } from '~~/server/utils/authorization'
import { requireThreadAccess } from '~~/server/utils/chat/access'
import { emitChatMemberJoined, emitChatThreadCreated } from '~~/server/utils/chat/events'
import { db } from '~~/server/utils/db'
import { requireUser } from '~~/server/utils/session'

const schema = z.strictObject({ memberIds: z.array(z.string().min(1)).min(1).max(100) })

export default defineEventHandler(async (event) => {
  const currentUser = requireUser(event)
  await requireAdmin(currentUser.id)
  const id = Number(getRouterParam(event, 'threadId'))
  if (!Number.isSafeInteger(id) || id <= 0) throw createError({ statusCode: 400, statusMessage: 'Invalid thread id' })
  await requireThreadAccess(currentUser.id, id)
  const parsed = schema.safeParse(await readBody(event))
  if (!parsed.success) throw createError({ statusCode: 400, statusMessage: 'Invalid participants' })
  const memberIds = [...new Set(parsed.data.memberIds)]
  const result = db.transaction(tx => {
    const thread = tx.select({ thread: chatThreads, orgId: project.projectPartnerId }).from(chatThreads)
      .innerJoin(project, eq(project.id, chatThreads.projectId))
      .innerJoin(chatThreadMembers, and(eq(chatThreadMembers.threadId, chatThreads.id), eq(chatThreadMembers.userId, currentUser.id)))
      .innerJoin(user, and(eq(user.id, currentUser.id), or(isNull(user.orgId), eq(user.orgId, project.projectPartnerId))))
      .where(eq(chatThreads.id, id)).get()
    if (!thread) throw createError({ statusCode: 404, statusMessage: 'Thread not found' })
    if (thread.thread.closedAt) throw createError({ statusCode: 409, statusMessage: 'Conversation is closed' })
    const valid = tx.select({ id: user.id }).from(user).where(and(inArray(user.id, memberIds), eq(user.isArchived, false), or(isNull(user.orgId), eq(user.orgId, thread.orgId)))).all()
    if (valid.length !== memberIds.length) throw createError({ statusCode: 400, statusMessage: 'Invalid participants' })
    const added = memberIds.filter(userId => tx.insert(chatThreadMembers).values({ threadId: id, userId }).onConflictDoNothing().run().changes > 0)
    return { thread: thread.thread, added }
  }, { behavior: 'immediate' })
  if (result.added.length) {
    try { await emitChatThreadCreated(result.thread, result.added) }
    catch (error) { console.error('[chat] failed to notify new participants', error) }
    for (const userId of result.added) {
      try { await emitChatMemberJoined(userId, id) }
      catch (error) { console.error('[chat] failed to subscribe participant', error) }
    }
  }
  return { added: result.added }
})
