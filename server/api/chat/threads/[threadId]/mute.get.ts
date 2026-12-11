import { createError, defineEventHandler, getRouterParam } from 'h3'
import { getConversationMute } from '~~/server/utils/chat/notifications'
import { requireUser } from '~~/server/utils/session'

export default defineEventHandler(async (event) => {
  const userId = requireUser(event).id
  const threadId = Number(getRouterParam(event, 'threadId'))
  if (!Number.isSafeInteger(threadId) || threadId <= 0) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid thread id' })
  }
  return getConversationMute(userId, threadId)
})
