import { createError, defineEventHandler, getRouterParam, readBody } from 'h3'
import { and, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { chatThreadMembers, chatThreadMessages } from '~~/server/db/schema'
import { db } from '~~/server/utils/db'
import { requireUser } from '~~/server/utils/session'
import { publishReadUpdate } from '~~/server/utils/chat/ws'

const bodySchema = z.strictObject({ messageId: z.number().int().positive().safe() })

export default defineEventHandler(async (event) => {
  const threadId = Number(getRouterParam(event, 'threadId'))
  if (!Number.isSafeInteger(threadId) || threadId <= 0) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid thread id' })
  }
  const user = requireUser(event)
  const body = bodySchema.safeParse(await readBody(event))
  if (!body.success) throw createError({ statusCode: 400, statusMessage: 'Invalid message id' })

  const result = db.transaction((trx) => {
    const membership = trx.select().from(chatThreadMembers).where(and(
      eq(chatThreadMembers.threadId, threadId), eq(chatThreadMembers.userId, user.id),
    )).get()
    if (!membership) return null
    const message = trx.select({ id: chatThreadMessages.id }).from(chatThreadMessages).where(and(
      eq(chatThreadMessages.threadId, threadId), eq(chatThreadMessages.id, body.data.messageId),
    )).get()
    if (!message) return null
    return trx.update(chatThreadMembers).set({
      lastReadMessageId: sql`MAX(${chatThreadMembers.lastReadMessageId}, ${message.id})`,
    }).where(and(eq(chatThreadMembers.threadId, threadId), eq(chatThreadMembers.userId, user.id)))
      .returning({ lastReadMessageId: chatThreadMembers.lastReadMessageId }).get()
  }, { behavior: 'immediate' })
  if (!result) throw createError({ statusCode: 404, statusMessage: 'Conversation or message not found' })
  publishReadUpdate(user.id, threadId)
  return result
})
