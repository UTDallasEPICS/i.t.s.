import { and, asc, eq, ne } from 'drizzle-orm'
import { createError } from 'h3'
import { chatConversationMutes, chatThreadMembers, chatThreadMessages, user } from '../../db/schema'
import { db } from '../db'
import { requireThreadAccess } from './access'

/**
 * Shared desktop/email suppression source of truth. Callers must independently
 * check membership and current project access before delivering any notification.
 * Missing rows are unmuted. Reading this preference never marks messages read.
 */
export function isConversationMuted(userId: string, threadId: number): boolean {
  return !!db.select({ threadId: chatConversationMutes.threadId })
    .from(chatConversationMutes)
    .where(and(eq(chatConversationMutes.userId, userId), eq(chatConversationMutes.threadId, threadId)))
    .get()
}

export async function getConversationMute(userId: string, threadId: number) {
  await requireThreadAccess(userId, threadId)
  return { muted: isConversationMuted(userId, threadId) }
}

export async function setConversationMute(userId: string, threadId: number, muted: boolean) {
  await requireThreadAccess(userId, threadId)
  if (muted) {
    db.insert(chatConversationMutes).values({ userId, threadId }).onConflictDoNothing().run()
  } else {
    db.delete(chatConversationMutes)
      .where(and(eq(chatConversationMutes.userId, userId), eq(chatConversationMutes.threadId, threadId)))
      .run()
  }
  return { muted }
}

export async function getMessageNotification(userId: string, threadId: number, messageId: number) {
  const thread = await requireThreadAccess(userId, threadId)
  const row = db.select({ message: chatThreadMessages, senderName: user.name })
    .from(chatThreadMessages)
    .innerJoin(user, eq(user.id, chatThreadMessages.userId))
    .where(and(eq(chatThreadMessages.id, messageId), eq(chatThreadMessages.threadId, threadId)))
    .get()
  if (!row) throw createError({ statusCode: 404, statusMessage: 'Message not found' })

  const participants = thread.name === null
    ? db.select({ name: user.name }).from(chatThreadMembers)
      .innerJoin(user, eq(user.id, chatThreadMembers.userId))
      .where(and(eq(chatThreadMembers.threadId, threadId), ne(chatThreadMembers.userId, userId)))
      .orderBy(asc(user.id)).all()
    : []

  return {
    senderName: row.senderName,
    conversationName: thread.name ?? (participants.map(member => member.name).join(', ') || 'Group conversation'),
    muted: isConversationMuted(userId, threadId),
    message: { ...row.message, createdAt: row.message.createdAt.toISOString() },
  }
}
