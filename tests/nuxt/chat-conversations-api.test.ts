// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, createRouter, defineEventHandler, toWebHandler, type H3EventContext } from 'h3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import { chatThreadMembers, chatThreadMessages, chatThreads, organization, project, tickets, user } from '../../server/db/schema'
import { db } from '../../server/utils/db'
import list from '../../server/api/chat/conversations/index.get'
import create from '../../server/api/chat/conversations/index.post'
import join from '../../server/api/chat/conversations/[threadId]/join.post'
import participants from '../../server/api/chat/conversations/[threadId]/participants/index.get'
import addParticipants from '../../server/api/chat/conversations/[threadId]/participants/index.post'
import history from '../../server/api/chat/threads/[threadId]/messages.get'
import send from '../../server/api/chat/threads/[threadId]/messages.post'
import markRead from '../../server/api/chat/threads/[threadId]/read.post'
import { emitChatMemberJoined, emitChatThreadCreated } from '../../server/utils/chat/events'

vi.mock('../../server/utils/db', async () => {
  const { default: Database } = await import('better-sqlite3')
  const { drizzle } = await import('drizzle-orm/better-sqlite3')
  const schema = await import('../../server/db/schema')
  return { db: drizzle(new Database(':memory:'), { schema }) }
})
vi.mock('../../server/utils/chat/events', () => ({
  emitChatMessage: vi.fn(), emitChatThreadCreated: vi.fn(), emitChatMemberJoined: vi.fn(),
}))

migrate(db, { migrationsFolder: './drizzle' })
db.$client.pragma('foreign_keys = ON')
afterAll(() => db.$client.close())

function request(path: string, userId: string, method = 'GET', body?: unknown) {
  const app = createApp()
  app.use(defineEventHandler(event => {
    event.context.user = { id: userId, name: userId, email: `${userId}@example.com`, emailVerified: true,
      createdAt: new Date(), updatedAt: new Date() } as NonNullable<H3EventContext['user']>
  }))
  const router = createRouter()
  router.get('/api/chat/conversations', list)
  router.post('/api/chat/conversations', create)
  router.post('/api/chat/conversations/:threadId/join', join)
  router.get('/api/chat/conversations/:threadId/participants', participants)
  router.post('/api/chat/conversations/:threadId/participants', addParticipants)
  router.get('/api/chat/threads/:threadId/messages', history)
  router.post('/api/chat/threads/:threadId/messages', send)
  router.post('/api/chat/threads/:threadId/read', markRead)
  app.use(router)
  return toWebHandler(app)(new Request(`http://localhost${path}`, {
    method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  }))
}

beforeEach(() => {
  vi.clearAllMocks()
  db.delete(tickets).run()
  db.delete(chatThreadMessages).run()
  db.delete(chatThreadMembers).run()
  db.delete(chatThreads).run()
  db.delete(project).run()
  db.delete(user).run()
  db.delete(organization).run()
  db.insert(organization).values([{ id: 'org', name: 'Partner' }, { id: 'other', name: 'Other' }]).run()
  db.insert(project).values({ id: 1, name: 'Project', githubRepo: 'test/repo', projectPartnerId: 'org' }).run()
  db.insert(user).values([
    { id: 'npts', name: 'NPTS', email: 'npts@example.com' },
    { id: 'other-npts', name: 'NPTS 2', email: 'other-npts@example.com' },
    { id: 'partner', name: 'Partner', email: 'partner@example.com', orgId: 'org' },
    { id: 'peer', name: 'Peer', email: 'peer@example.com', orgId: 'org' },
    { id: 'outsider', name: 'Other', email: 'outsider@example.com', orgId: 'other' },
    { id: 'archived', name: 'Archived', email: 'archived@example.com', orgId: 'org', isArchived: true },
  ]).run()
})

const payload = { projectId: 1, memberIds: ['partner'], message: 'Hello' }

describe('partner conversations', () => {
  it('allows admin members to add eligible participants and rejects partners or invalid additions', async () => {
    const { thread } = await (await request('/api/chat/conversations', 'npts', 'POST', payload)).json()
    const path = `/api/chat/conversations/${thread.id}/participants`
    expect((await request(path, 'outsider')).status).toBe(403)
    expect((await request(path, 'partner')).status).toBe(403)
    expect((await request(path, 'other-npts')).status).toBe(404)
    const options = await (await request(path, 'npts')).json()
    expect(options.map((person: { id: string }) => person.id)).toContain('other-npts')
    expect(options.map((person: { id: string }) => person.id)).not.toContain('outsider')
    expect(options.map((person: { id: string }) => person.id)).not.toContain('archived')
    expect((await request(path, 'npts', 'POST', { memberIds: ['other-npts', 'outsider'] })).status).toBe(400)
    expect((await request(path, 'partner', 'POST', { memberIds: ['other-npts'] })).status).toBe(403)
    expect((await request(path, 'npts', 'POST', { memberIds: ['other-npts'] })).status).toBe(200)
    expect(emitChatMemberJoined).toHaveBeenCalledWith('other-npts', thread.id)
    expect(emitChatThreadCreated).toHaveBeenCalledWith(expect.objectContaining({ id: thread.id }), ['other-npts'])
    expect(await (await request(path, 'npts', 'POST', { memberIds: ['other-npts'] })).json()).toEqual({ added: [] })
    expect((await request(`/api/chat/threads/${thread.id}/messages`, 'other-npts', 'POST', { plainTextBody: 'Hello' })).status).toBe(201)
  })
  it('reports whether each conversation has a linked ticket', async () => {
    const linked = await (await request('/api/chat/conversations', 'npts', 'POST', payload)).json()
    const unlinked = await (await request('/api/chat/conversations', 'npts', 'POST', { ...payload, name: 'Other' })).json()
    const ticket = db.insert(tickets).values({ projectId: 1, title: 'Issue', status: 'open', description: 'Details', timestamp: '2026-01-01', chatThreadId: linked.thread.id }).returning().get()

    const result = await (await request('/api/chat/conversations', 'partner')).json()
    expect(result.find((thread: { id: number }) => thread.id === linked.thread.id).hasLinkedTicket).toBe(true)
    expect(result.find((thread: { id: number }) => thread.id === linked.thread.id).linkedTicketId).toBe(ticket.id)
    expect(result.find((thread: { id: number }) => thread.id === unlinked.thread.id).hasLinkedTicket).toBe(false)
    expect(result.find((thread: { id: number }) => thread.id === unlinked.thread.id).linkedTicketId).toBeNull()
  })

  it('tracks unread messages per member, advances monotonically, and rejects nonmembers and foreign messages', async () => {
    const { thread } = await (await request('/api/chat/conversations', 'npts', 'POST', payload)).json()
    const path = `/api/chat/threads/${thread.id}/read`
    const initial = db.select().from(chatThreadMessages).all()[0]!
    expect(await (await request('/api/chat/conversations', 'partner')).json()).toMatchObject([{ hasUnread: true }])
    expect(await (await request('/api/chat/conversations', 'partner')).json()).toMatchObject([{ firstUnreadMessageId: initial.id }])
    expect(await (await request('/api/chat/conversations', 'npts')).json()).toMatchObject([{ hasUnread: false }])
    expect((await request(path, 'outsider', 'POST', { messageId: initial.id })).status).toBe(404)
    expect((await request(path, 'partner', 'POST', { messageId: 99999 })).status).toBe(404)
    expect((await request(path, 'partner', 'POST', { messageId: initial.id })).status).toBe(200)
    expect(await (await request('/api/chat/conversations', 'partner')).json()).toMatchObject([{ hasUnread: false }])
    await request(`/api/chat/threads/${thread.id}/messages`, 'npts', 'POST', { plainTextBody: 'New' })
    await request(`/api/chat/threads/${thread.id}/messages`, 'partner', 'POST', { plainTextBody: 'Mine' })
    const latest = db.select().from(chatThreadMessages).all().at(-1)!
    expect(await (await request('/api/chat/conversations', 'partner')).json()).toMatchObject([{ hasUnread: true }])
    await request(path, 'partner', 'POST', { messageId: latest.id })
    const older = await (await request(path, 'partner', 'POST', { messageId: initial.id })).json()
    expect(older.lastReadMessageId).toBe(latest.id)
    expect(await (await request('/api/chat/conversations', 'partner')).json()).toMatchObject([{ hasUnread: false }])
  })

  it('starts a joining member at the latest message without resetting an existing member', async () => {
    const { thread } = await (await request('/api/chat/conversations', 'npts', 'POST', payload)).json()
    const joinPath = `/api/chat/conversations/${thread.id}/join`
    await request(joinPath, 'other-npts', 'POST')
    expect(await (await request('/api/chat/conversations', 'other-npts')).json()).toMatchObject([{ hasUnread: false }])
    await request(`/api/chat/threads/${thread.id}/messages`, 'partner', 'POST', { plainTextBody: 'After joining' })
    await request(joinPath, 'other-npts', 'POST')
    expect(await (await request('/api/chat/conversations', 'other-npts')).json()).toMatchObject([{ hasUnread: true }])
  })

  it('creates channels independently and reuses group DMs while sending the new message', async () => {
    const first = await (await request('/api/chat/conversations', 'npts', 'POST', payload)).json()
    const next = await (await request('/api/chat/conversations', 'npts', 'POST', { ...payload, message: 'Again' })).json()
    const channel = await (await request('/api/chat/conversations', 'npts', 'POST', { ...payload, name: 'Planning' })).json()
    expect(next.thread.id).toBe(first.thread.id)
    expect(channel.thread.id).not.toBe(first.thread.id)
    expect(db.select().from(chatThreadMessages).all()).toHaveLength(3)
    const members = db.select().from(chatThreadMembers).all().filter(member => member.threadId === first.thread.id).map(member => member.userId)
    expect(members.sort()).toEqual(['npts', 'partner', 'peer'])
  })

  it('prevents partners from creating and rejects cross-organization members', async () => {
    expect((await request('/api/chat/conversations', 'partner', 'POST', payload)).status).toBe(403)
    expect((await request('/api/chat/conversations', 'npts', 'POST', { ...payload, memberIds: ['outsider'] })).status).toBe(400)
    expect(db.select().from(chatThreads).all()).toHaveLength(0)
  })

  it('rejects messages over 4000 characters for new conversations and replies', async () => {
    expect((await request('/api/chat/conversations', 'npts', 'POST', { ...payload, message: 'x'.repeat(4001) })).status).toBe(400)
    const { thread } = await (await request('/api/chat/conversations', 'npts', 'POST', { ...payload, message: 'x'.repeat(4000) })).json()
    expect((await request(`/api/chat/threads/${thread.id}/messages`, 'npts', 'POST', { plainTextBody: 'x'.repeat(4001) })).status).toBe(400)
    expect((await request(`/api/chat/threads/${thread.id}/messages`, 'npts', 'POST', { plainTextBody: 'x'.repeat(4000) })).status).toBe(201)
  })

  it('lets NPTS preview before joining but only members can send; join is idempotent', async () => {
    const { thread } = await (await request('/api/chat/conversations', 'npts', 'POST', payload)).json()
    const path = `/api/chat/threads/${thread.id}/messages`
    expect((await request(path, 'other-npts')).status).toBe(200)
    expect((await request(path, 'peer')).status).toBe(200)
    expect((await request(path, 'outsider')).status).toBe(404)
    expect((await request(path, 'other-npts', 'POST', { plainTextBody: 'Reply' })).status).toBe(404)
    expect((await request(`/api/chat/conversations/${thread.id}/join`, 'peer', 'POST')).status).toBe(403)
    expect((await request(`/api/chat/conversations/${thread.id}/join`, 'other-npts', 'POST')).status).toBe(200)
    expect((await request(`/api/chat/conversations/${thread.id}/join`, 'other-npts', 'POST')).status).toBe(200)
    expect(emitChatMemberJoined).toHaveBeenCalledTimes(2)
    expect(emitChatMemberJoined).toHaveBeenCalledWith('other-npts', thread.id)
    expect((await request(path, 'other-npts', 'POST', { plainTextBody: 'Reply' })).status).toBe(201)
  })

  it('lists only memberships for partners but allows NPTS to discover all', async () => {
    await request('/api/chat/conversations', 'npts', 'POST', payload)
    expect(await (await request('/api/chat/conversations', 'peer')).json()).toHaveLength(1)
    expect(await (await request('/api/chat/conversations', 'outsider')).json()).toEqual([])
    expect(await (await request('/api/chat/conversations', 'partner')).json()).toHaveLength(1)
    expect(await (await request('/api/chat/conversations', 'other-npts')).json()).toMatchObject([{ isMember: false }])
  })

  it('sorts by latest activity time, using creation time for conversations without messages', async () => {
    const threads = db.insert(chatThreads).values([
      { projectId: 1, name: 'Recent message', createdAt: new Date('2026-01-01T00:00:00Z') },
      { projectId: 1, name: 'Older message', createdAt: new Date('2026-01-02T00:00:00Z') },
      { projectId: 1, name: 'No messages', createdAt: new Date('2026-01-03T00:00:00Z') },
    ]).returning().all()
    db.insert(chatThreadMessages).values([
      { threadId: threads[0]!.id, userId: 'npts', plainTextBody: 'Newest', createdAt: new Date('2026-01-05T00:00:00Z') },
      { threadId: threads[0]!.id, userId: 'npts', plainTextBody: 'Inserted later but older', createdAt: new Date('2026-01-01T00:00:00Z') },
      { threadId: threads[1]!.id, userId: 'npts', plainTextBody: 'Older', createdAt: new Date('2026-01-02T00:00:00Z') },
    ]).run()
    const result = await (await request('/api/chat/conversations', 'npts')).json()
    expect(result.map((thread: { name: string }) => thread.name)).toEqual(['Recent message', 'No messages', 'Older message'])
    expect(result[0].latestMessage.plainTextBody).toBe('Newest')
    expect(result[0].latestMessage.senderName).toBe('NPTS')
  })
})
