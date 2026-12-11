import { createError, defineEventHandler, getRouterParam } from 'h3'
import { getMessageNotification } from '~~/server/utils/chat/notifications'
import { requireUser } from '~~/server/utils/session'

export default defineEventHandler(async (event) => {
  const userId = requireUser(event).id
  const threadId = Number(getRouterParam(event, 'threadId'))
  const messageId = Number(getRouterParam(event, 'messageId'))
  if (!Number.isSafeInteger(threadId) || threadId <= 0
    || !Number.isSafeInteger(messageId) || messageId <= 0) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid thread or message id' })
  }
  return getMessageNotification(userId, threadId, messageId)
})
