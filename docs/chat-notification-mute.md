# Shared conversation mute contract (#106 / #107)

`chat_conversation_mutes` stores account-level notification suppression by
`(thread_id, user_id)`. Row present = muted, absent = unmuted. It is shared across
devices and notification channels, not a browser permission or email opt-in.
Unmuting deletes the row. Repeated writes are idempotent.

- `GET /api/chat/threads/:threadId/mute` → `{ muted: boolean }`.
- `PUT /api/chat/threads/:threadId/mute`, body exactly `{ muted: boolean }` → the
  saved `{ muted }`.
- `GET /api/chat/threads/:threadId/notifications/:messageId` →
  `{ senderName, conversationName, muted, message: { id, threadId, userId,
  plainTextBody, createdAt } }`. `createdAt` is an ISO timestamp. Names and message
  content are resolved from the database, not trusted socket/client metadata.
  Unnamed conversation labels list the other members (stable user-ID order),
  falling back to `Group conversation`.

All endpoints require authentication (401), actual thread membership **and**
current project access (404 on denied/missing resources, including NPTS users
without membership). Message IDs must belong to the requested thread. Invalid
IDs/bodies return 400. No endpoint changes unread/read state.

Email delivery must use `isConversationMuted(userId, threadId)` from
`server/utils/chat/notifications.ts` immediately before sending, **in addition to**
its own current membership/project authorization and email opt-in checks. The
helper only reads mute state; it does not authorize delivery. Muted rows survive
membership removal, so rejoining does not silently unmute; deleting the user or
thread cascades their rows.

Clients should re-fetch mute state when deciding whether to display an alert.
These endpoints do not push preference changes to other devices; notification
metadata lookup includes the current shared mute state.
