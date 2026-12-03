import { createError, defineEventHandler, getRouterParam, readBody } from 'h3'
import { z } from 'zod'
import { setConversationMute } from '~~/server/utils/chat/notifications'
import { requireUser } from '~~/server/utils/session'

const bodySchema = z.object({ muted: z.boolean() }).strict()

export default defineEventHandler(async (event) => {
  const userId = requireUser(event).id
  const threadId = Number(getRouterParam(event, 'threadId'))
  if (!Number.isSafeInteger(threadId) || threadId <= 0) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid thread id' })
  }
  const body = bodySchema.safeParse(await readBody(event))
  if (!body.success) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid mute preference' })
  }
  return setConversationMute(userId, threadId, body.data.muted)
})
