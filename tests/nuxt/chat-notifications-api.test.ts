// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, createRouter, defineEventHandler, toWebHandler, type H3EventContext } from 'h3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import { eq } from 'drizzle-orm'
import Database from 'better-sqlite3'
import { rmSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  chatConversationMutes, chatThreadMembers, chatThreadMessages, chatThreads, organization, project, user,
} from '../../server/db/schema'
import { db } from '../../server/utils/db'
import { isConversationMuted } from '../../server/utils/chat/notifications'
import getMute from '../../server/api/chat/threads/[threadId]/mute.get'
import putMute from '../../server/api/chat/threads/[threadId]/mute.put'
import getNotification from '../../server/api/chat/threads/[threadId]/notifications/[messageId].get'

vi.mock('../../server/utils/db', async () => {
  const { default: Database } = await import('better-sqlite3')
  const { drizzle } = await import('drizzle-orm/better-sqlite3')
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const schema = await import('../../server/db/schema')
  const filename = join(mkdtempSync(join(tmpdir(), 'its-chat-notifications-')), 'test.sqlite')
  return { db: drizzle(new Database(filename), { schema }) }
})

migrate(db, { migrationsFolder: './drizzle' })
db.$client.pragma('foreign_keys = ON')
afterAll(() => {
  const directory = dirname(db.$client.name)
  db.$client.close()
  rmSync(directory, { recursive: true })
})

const createdAt = new Date('2026-01-01T12:00:00.000Z')
function request(path = '1/mute', userId: string | null = 'member', body?: unknown) {
  const app = createApp()
  app.use(defineEventHandler((event) => {
    if (userId !== null) {
      event.context.user = {
        id: userId, name: userId, email: `${userId}@example.com`,
        emailVerified: true, createdAt, updatedAt: createdAt,
      } as NonNullable<H3EventContext['user']>
    }
  }))
  const router = createRouter()
  router.get('/api/chat/threads/:threadId/mute', getMute)
  router.put('/api/chat/threads/:threadId/mute', putMute)
  router.get('/api/chat/threads/:threadId/notifications/:messageId', getNotification)
  app.use(router)
  return toWebHandler(app)(new Request(`http://localhost/api/chat/threads/${path}`, body === undefined
    ? undefined
    : { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
}

beforeEach(() => {
  db.delete(chatConversationMutes).run()
  db.delete(chatThreadMessages).run()
  db.delete(chatThreadMembers).run()
  db.delete(chatThreads).run()
  db.delete(project).run()
  db.delete(user).run()
  db.delete(organization).run()
  db.insert(organization).values([{ id: 'org', name: 'Partner' }, { id: 'other', name: 'Other' }]).run()
  db.insert(project).values({ id: 1, name: 'Project', githubRepo: 'example/project', projectPartnerId: 'org' }).run()
  db.insert(user).values([
    { id: 'member', name: 'Member', email: 'member@example.com', orgId: 'org' },
    { id: 'sender', name: 'Actual sender', email: 'sender@example.com', orgId: 'org' },
    { id: 'peer', name: 'Peer', email: 'peer@example.com', orgId: 'org' },
    { id: 'npts', name: 'NPTS', email: 'npts@example.com' },
    { id: 'revoked', name: 'Revoked', email: 'revoked@example.com', orgId: 'other' },
  ]).run()
  db.insert(chatThreads).values([
    { id: 1, projectId: 1, name: 'Launch', createdAt },
    { id: 2, projectId: 1, createdAt },
  ]).run()
  db.insert(chatThreadMembers).values([
    { threadId: 1, userId: 'member', createdAt },
    { threadId: 1, userId: 'sender', createdAt },
    { threadId: 1, userId: 'revoked', createdAt },
    { threadId: 2, userId: 'member', createdAt },
    { threadId: 2, userId: 'sender', createdAt },
  ]).run()
  db.insert(chatThreadMessages).values([
    { id: 10, threadId: 1, userId: 'sender', plainTextBody: 'Actual database body', createdAt },
    { id: 20, threadId: 2, userId: 'sender', plainTextBody: 'Another conversation', createdAt },
  ]).run()
})

describe('account conversation mute', () => {
  it('defaults to false, persists across connections, is idempotent and account/thread scoped', async () => {
    expect(await (await request()).json()).toEqual({ muted: false })
    for (let i = 0; i < 2; i++) {
      expect(await (await request('1/mute', 'member', { muted: true })).json()).toEqual({ muted: true })
    }
    expect(await (await request()).json()).toEqual({ muted: true })
    expect(db.select().from(chatConversationMutes).all()).toHaveLength(1)
    const reopened = new Database(db.$client.name)
    try {
      expect(reopened.prepare('SELECT * FROM chat_conversation_mutes').all()).toEqual([
        { thread_id: 1, user_id: 'member' },
      ])
    } finally {
      reopened.close()
    }
    expect(isConversationMuted('member', 1)).toBe(true)
    expect(isConversationMuted('sender', 1)).toBe(false)
    expect(isConversationMuted('member', 2)).toBe(false)
    for (let i = 0; i < 2; i++) {
      expect(await (await request('1/mute', 'member', { muted: false })).json()).toEqual({ muted: false })
    }
    expect(isConversationMuted('member', 1)).toBe(false)
  })

  it.each([{}, { muted: 'true' }, { muted: 1 }, { muted: null }, { muted: true, userId: 'sender' }, null])(
    'rejects invalid bodies: %j', async (body) => {
      expect((await request('1/mute', 'member', body)).status).toBe(400)
      expect(db.select().from(chatConversationMutes).all()).toEqual([])
    },
  )

  it('does not modify messages, membership or thread/read-related state', async () => {
    const snapshot = () => ({
      messages: db.select().from(chatThreadMessages).all(),
      members: db.select().from(chatThreadMembers).all(),
      threads: db.select().from(chatThreads).all(),
    })
    const before = snapshot()
    await request('1/mute', 'member', { muted: true })
    await request('1/notifications/10')
    await request('1/mute')
    await request('1/mute', 'member', { muted: false })
    expect(snapshot()).toEqual(before)
  })
})

describe('notification metadata', () => {
  it('returns actual DB sender, conversation, wire message and current mute state', async () => {
    await request('1/mute', 'member', { muted: true })
    expect(await (await request('1/notifications/10')).json()).toEqual({
      senderName: 'Actual sender', conversationName: 'Launch', muted: true,
      message: { id: 10, threadId: 1, userId: 'sender', plainTextBody: 'Actual database body', createdAt: createdAt.toISOString() },
    })
    db.update(user).set({ name: 'Renamed sender' }).where(eq(user.id, 'sender')).run()
    expect(await (await request('2/notifications/20')).json()).toMatchObject({
      senderName: 'Renamed sender', conversationName: 'Renamed sender', muted: false,
    })
  })

  it('hides missing messages and messages belonging to another thread', async () => {
    expect((await request('1/notifications/20')).status).toBe(404)
    expect((await request('1/notifications/999')).status).toBe(404)
  })

  it('uses a fallback for an unnamed conversation with no other members', async () => {
    db.delete(chatThreadMembers).where(eq(chatThreadMembers.userId, 'sender')).run()
    expect(await (await request('2/notifications/20')).json()).toMatchObject({
      conversationName: 'Group conversation',
    })
  })
})

describe('authorization and validation', () => {
  it.each([null, 'peer', 'npts', 'revoked', 'missing'])('rejects unauthorized user %s on every endpoint', async (userId) => {
    const expected = userId === null ? 401 : 404
    expect((await request('1/mute', userId)).status).toBe(expected)
    expect((await request('1/mute', userId, { muted: true })).status).toBe(expected)
    expect((await request('1/notifications/10', userId)).status).toBe(expected)
    expect(db.select().from(chatConversationMutes).all()).toEqual([])
  })

  it('allows NPTS members but immediately denies lost membership and revoked project access', async () => {
    db.insert(chatThreadMembers).values({ threadId: 1, userId: 'npts', createdAt }).run()
    expect((await request('1/notifications/10', 'npts')).status).toBe(200)
    await request('1/mute', 'member', { muted: true })
    db.delete(chatThreadMembers).where(eq(chatThreadMembers.userId, 'member')).run()
    expect((await request()).status).toBe(404)
    expect((await request('1/mute', 'member', { muted: false })).status).toBe(404)
    expect((await request('1/notifications/10')).status).toBe(404)
    expect(isConversationMuted('member', 1)).toBe(true)
    db.update(project).set({ projectPartnerId: 'other' }).run()
    expect((await request('1/notifications/10', 'sender')).status).toBe(404)
  })

  it.each(['0', '-1', '1.5', 'abc', '9007199254740992'])('rejects invalid route id %s', async (id) => {
    expect((await request(`${id}/mute`)).status).toBe(400)
    expect((await request(`${id}/mute`, 'member', { muted: true })).status).toBe(400)
    expect((await request(`1/notifications/${id}`)).status).toBe(400)
    expect((await request(`${id}/notifications/10`)).status).toBe(400)
  })

  it('hides nonexistent threads', async () => {
    expect((await request('999/mute')).status).toBe(404)
    expect((await request('999/mute', 'member', { muted: true })).status).toBe(404)
    expect((await request('999/notifications/10')).status).toBe(404)
  })
})
