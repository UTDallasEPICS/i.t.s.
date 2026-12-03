import { and, eq } from 'drizzle-orm'
import { createError, defineEventHandler, getRouterParam } from 'h3'
import { chatThreadMembers, chatThreads, tickets } from '../../../db/schema'
import { emitChatMemberJoined, emitChatThreadCreated } from '../../../utils/chat/events'
import { db } from '../../../utils/db'
import { parseTicketId, readAccessibleTicket, requireTicketUser } from '../../../utils/ticket-access'

export default defineEventHandler(async (event) => {
  const ticketId = parseTicketId(getRouterParam(event, 'id'))
  const result = db.transaction((tx) => {
    const currentUser = requireTicketUser(event, tx)
    const ticket = readAccessibleTicket(ticketId, currentUser, tx)
    let thread = ticket.chatThreadId === null ? undefined : tx.select().from(chatThreads)
      .where(and(eq(chatThreads.id, ticket.chatThreadId), eq(chatThreads.projectId, ticket.projectId))).get()
    if (ticket.chatThreadId !== null && !thread) {
      throw createError({ statusCode: 409, statusMessage: 'Linked conversation is unavailable' })
    }
    const created = !thread
    if (!thread) {
      thread = tx.insert(chatThreads).values({ projectId: ticket.projectId, name: `Ticket #${ticket.id}: ${ticket.title}` }).returning().get()
      tx.update(tickets).set({ chatThreadId: thread.id }).where(eq(tickets.id, ticket.id)).run()
    }
    const joined = tx.insert(chatThreadMembers).values({ threadId: thread.id, userId: currentUser.id })
      .onConflictDoNothing().run().changes > 0
    return { thread, userId: currentUser.id, created, joined }
  }, { behavior: 'immediate' })

  if (result.created) {
    try { await emitChatThreadCreated(result.thread, [result.userId]) }
    catch (error) { console.error('[chat] failed to emit thread-created', error) }
  }
  if (result.joined) {
    try { await emitChatMemberJoined(result.userId, result.thread.id) }
    catch (error) { console.error('[chat] failed to emit member-joined', error) }
  }
  return { threadId: result.thread.id }
})
