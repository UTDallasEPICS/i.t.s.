# Browser chat notifications

Desktop notifications run while an authenticated ITS page is open, including
outside chat. There is no push subscription, service worker, custom audio, email
delivery, or change to unread/read tracking.

## Preferences and compatibility

Chat offers an explicit enable button with a message-preview warning and a
dismiss action. The persistent desktop settings disclosure remains available
after dismissal. Enabling and dismissal live in this browser profile's local
storage, independently of account email preferences and other devices.

The open-page implementation requires a secure context, a usable `Notification`
constructor, Web Locks, and writable local storage. Browsers without those APIs
are unsupported rather than given an unreliable cross-tab fallback. Some mobile
browsers expose `Notification` but reject its constructor; delivery catches this
and displays compatibility guidance. It never silently installs push support or
automatically requests permission.

Notification previews contain sender, message text, and conversation context in
the body (there is no interoperable tertiary-context field). Browser/OS settings
control truncation, sounds, and Do Not Disturb. Clicking focuses/reuses the
delivering ITS tab and routes through normal authentication/access handling.

## Delivery and coordination

- The authenticated app lifecycle subscribes to the shared session socket.
- Identity changes reauthenticate retained socket subscribers and discard old
  readiness/events; logout disconnects the transport without reconnecting.
- Each connection's `ready.messageCursor` baselines committed history on the
  server. Only subsequent message events above that cursor are eligible. REST
  history and reconnect catch-up are not notification sources.
  Deploy the server before clients: legacy readiness frames without a cursor
  intentionally leave desktop delivery disabled, while ordinary chat still works.
- An account-scoped Web Lock elects one emitter for each event. There is no
  long-lived leader whose closure can strand later messages: the browser releases
  locks when a tab dies.
- Under the lock, a fresh authorized metadata request verifies membership,
  project access, and shared mute state. Names/text come from the database, not
  untrusted event display metadata. Lookups time out after five seconds, releasing
  the delivery lock so an unhealthy request cannot block other tabs indefinitely.
- A durable account/message claim is written before delivery, including when an
  eligible message is suppressed by mute or focused presence. It survives
  reconnects and tab restarts. Claims are not expired; clearing browser storage
  resets local preferences and delivery memory.
- Focus/visibility/route changes update account-scoped presence immediately.
  Heartbeats refresh it every second; entries older than four seconds are
  ignored. Scroll position does not participate.
- Logout/account switches cancel in-flight work, remove local presence, close
  outstanding notifications, and unsubscribe.

At-most-once delivery deliberately favors avoiding duplicate alerts: if a tab
crashes after persisting a claim but before calling the OS, that individual alert
can be lost. Other queued/future events proceed in the next tab. Storage quota or
API errors fail closed with compatibility guidance, never with uncoordinated
duplicate alerts. Network/access failures drop the event rather than replaying
it later. Separate browser installations can each notify.

Shared desktop/email mute contract: [chat-notification-mute.md](chat-notification-mute.md).
Apply database migrations before deploying.

## Verification

Deterministic tests mock browser permissions/notification APIs, focus/visibility,
time, shared storage, serialized Web Locks, and session events. API tests use a
real migrated in-memory SQLite database. The socket tests exercise a real Node
WebSocket handshake and the history baseline.

Real OS/browser permission prompts, focus behavior under browser anti-abuse
policies, native notification rendering/clicks, and audible OS output still
require manual verification on target browsers. Headless tests do not prove
those behaviors. Include a constructor-incompatible mobile browser and check
that compatibility guidance appears without an automatic permission prompt.

The implementation session also visually checked the actual chat page in
headless Chromium with a disposable local database: expanded unsupported-browser
guidance rendered correctly, and clicking Mute changed the persisted control to
Unmute. That HTTP-origin check does not verify native notification delivery.

## Post-deploy monitoring and validation

Deploy migration 0014 first, then server and client code. Leave the additive mute
table intact on application rollback so preferences survive.

During the first release validation window, the deploy owner should check
`/api/chat/threads/*/mute` and `/api/chat/threads/*/notifications/*` responses,
browser console errors, and existing `[chat] failed to emit` server logs.
Healthy signals: authorized requests succeed, access-revoked requests return
404, permission is requested only after a click, and two same-account tabs emit
at most one OS notification. Validate outside-chat delivery and failover after
closing the delivering tab.

Repeated 5xx responses, duplicate notifications, unauthorized metadata, or broken
chat are rollback/disable triggers. Users can immediately disable the local
desktop setting; redeploy the prior application build if chat is affected.
Complete the native-browser manual checks above before marking the draft ready.
