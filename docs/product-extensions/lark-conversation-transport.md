# Lark Conversation Transport

The bot transport described here and the [personal identity transport](lark-user-identity.md)
have separate credentials and delivery ledgers. Both run agents through the native AgentManager.

Keep lifecycle wiring in `lark-channel-service.ts`; delivery, callbacks, and streaming belong to
`channels/lark/lark-channel-transport.ts` and `lark-conversation-transport.ts`. Do not create a second
Agent or permission queue. The callback answers the original `AgentManager` pending request through
`respondToAgentPermission`.

## Integration

`LarkChannelTransport` is the channel-facing facade:

- `register(context, replyMessageId, owner, formatDraft?)` binds the immutable invocation before
  `sendPromptToAgent`. An owner is the paired source sender or the current OAuth owner, never an
  arbitrary substitute/group-processor sender.
- Forward manager events with `handleAgentEvent` before private-answer and processor early returns.
- Use `conversation.startBotEvents(botId, config, handler, recallHandler)` for the existing bot
  subscription. The transport persists recall intent before calling the channel cancellation handler.
- `complete(agentId, formattedText, sourceMessageId?, destination?)` returns the first delivered
  message, `null` for suppressed/failed delivery, or `undefined` only for an unsupported legacy
  adapter. Only `undefined` may fall back to the channel's legacy send.
- `discard(agentId, preserveBinding?, sourceMessageId?)` handles policy skips. Pass the captured
  source message so a delayed skip cannot revoke a replacement's answer. Discard cancels its captured
  binding before awaiting revocation and removes it only if it still owns the map entry afterward.
  Await source-scoped `release` after completion and `close` during channel stop.

Concurrent completion events share one relay completion and one invocation-local final delivery.
Every caller waits for the same receipt before cleanup. `release` waits for an in-flight final
delivery and removes only its captured binding, preserving a replacement invocation. Source
recall, policy discard and permission guards retain their immediate cancellation behavior.

Final routing remains the existing user directive, bot mention routing, substitute disclosure,
human mention prefix, thread bookkeeping, local substitute relay, and task completion sequence.
Incomplete routing markers and policy-skip markers never enter published answers. All assistant
drafts remain local until completion and policy acceptance. With answer evaluation enabled, the bot
sends the complete Markdown answer and configured buttons in the same JSON 2.0 card. The sending
bot supplies the inherited button list. Substitute, group-processor and command tasks may override
it with their own `answerCardActions`: absent/null inherits, `[]` explicitly disables buttons,
and a nonempty list overrides without editing the bot. Task-specific switches still control card use.
Command button overrides are independent of target inheritance. Freeze the effective list
in the first answer policy snapshot, and validate rating callbacks against that list. HTTP/HTTPS
links use `open_url` without a rating callback. Link-only cards do not wait for evaluation.
Ratings and voice actions update that card while retaining its body and external links. Oversized answers use ordered answer cards; only
the last card contains feedback. Code fences reopen and continued tables repeat their headers.
The final card owns both the answer and evaluation receipt; its send failure fails final delivery.
An unknown send result blocks automatic resend. All cards use the existing delivery ledger, UUIDs,
task observers and recall guards.

With evaluation disabled or an explicitly empty button list, plain answers, mentions and bare links use ordinary `text`; headings,
lists, styles and links use ordinary `post`. Long answers split while preserving Unicode and atomic
mentions. Image references remain links, and code examples keep mention syntax literal. These
answers only register the neutral answer ledger for voice. The first receipt registers existing
thread routing. Reviewed replies and tasks answering as the bot use the same final delivery path.
Personal-account replies retain their ordinary-message transport.

The three editors share `LarkTaskAnswerCardActionsField` behind `larkTaskAnswerCardActions`.
First customization copies the effective bot list; returning to inheritance saves null, while
restoring defaults saves the standard list. Identity/AI-Bash changes retain button drafts.
Personal replies cannot use bot cards; Bash output remains in logs. Automatic delivery,
reviewed delivery and recovered task delivery use the captured task configuration. Already
published answers keep their first policy snapshot for rating and voice callbacks.

Personal-read, bot-reply tasks keep replies inside an existing source topic. The native numeric
root ID is resolved to the bot's `om_` ID only after confirming the original group, root message
position and creation second against a bounded OpenAPI message list. Missing, ambiguous or
potentially truncated results fail at reply preparation before claiming or sending an answer.
The bot invocation stores the mapped root and retains the numeric source message for task
deduplication; it does not store a native numeric ID as an OpenAPI thread ID. Main-chat quotes
alone do not establish a topic. Private relay replies continue to use the forwarded source root.

Final substitute answers apply the task snapshot's disclosure setting, including automatic and
reviewed replies through both the native transport and direct adapter. The default prompt is
`【机器人代答】`; a configured prompt appears once, and disabling it removes that leading prompt.
Group processors do not acquire a substitute disclosure.

## Recovery

Busy-agent relays remain in the channel's server-owned FIFO. `getStatus` and
`channel.lark.status_changed` expose an optional `queuedMessages` snapshot containing only Agent
ID, bot ID, source message ID, display text, creation time, and an optional editing marker.
Enqueue, dequeue, and queue mutations publish the
snapshot. Never expose relay credentials, participants, or invocation prompts.

The composer mounts `LarkRelayQueueView` above the input and filters the shared channel snapshot by
Agent. It shows the message text with a “Lark · Queued” label and removes the row when the server
dequeues it. Settings and the composer share `useLarkChannelStatus`; reconnecting or mounting a
conversation refreshes the authoritative snapshot. Older status snapshots without this optional
field produce an empty list, and hosts without Lark channel support receive no status request.
Hosts advertising `lark_relay_queue_actions` reuse the local queue's drag handle, edit, remove,
and steer controls. The rows remain in the server-owned Lark queue. A single
`channel.lark.queue.mutate` RPC addresses the Agent and the original bot/message identity.
Editing reserves the item with a bounded, renewable lease before loading its text into the
composer. Save updates that item; cancel restores the original text. Both restore the previous
composer draft. A reserved queue head pauses automatic dispatch until save, cancel, or lease
expiry. Tokens never enter shared status snapshots.

Reordering changes only existing items and preserves concurrent additions. Removing a queued
item prevents its execution without deleting the original Lark message. Steer dispatches the
selected item immediately using its original routing and invocation attribution, even when it
is not the queue head. Providers accepting steer continue the same turn; other providers retain
the ordinary composer action's replacement behavior. A failed send retains the queued item and
the previous in-flight reply binding. New and replacement turns must reach provider startup
acceptance before the item is consumed. Service terminal bookkeeping and state-driven permission
delivery are staged together with final answer delivery until admission commits or rolls back.
Queue mutations share an absolute 160-second admission deadline starting before serialization,
covering preparation, history, loading, steer, and startup. Iterator startup is additionally
limited to 60 seconds or the remaining admission budget. The client RPC allows 180 seconds.
Late acknowledgements cannot commit attribution or consume the row after admission expires.
The owned uncertain provider session is quarantined and receives bounded interrupt/close
requests independently of replacement creation. Failed or stalled recovery cannot reuse that
session; recovery itself is bounded and late replacements are closed without registration.
These fences do not undo provider effects that already ran. Failed admission does not cause
an automatic error-retry loop; a genuine completion of a still-live predecessor resumes FIFO,
and explicit retry remains available. Recalled source messages are
removed as terminal skips so surviving queued items continue in order. Late events from a
replaced turn cannot cancel the new invocation. While editing relay text, immediate composer
slash commands complete as literal text. Older hosts keep the display-only queue and show an
upgrade notice for these actions.

`LarkConversationTransport` exposes `send`, `sendText`, `startStream`, `getReceipt`, `revoke`,
`recoverRevocation`, and `isSourceRevoked`. A delivery target binds bot, app, destination chat,
stable delivery ID, original source message and, for relay delivery, original source chat.

Receipts in `channels/lark-delivery-receipts.json` contain UUIDs, digests, message/card references,
status and timestamps, not prompts or credentials. One daemon owns the file. Terminal receipts
expire after seven days; pending sends and revocations are preserved. Both receipt collections are
bounded at 5,000. Active streams and invocation bindings are bounded at 512; streaming retains one
in-flight write and one replaceable snapshot for explicit stream consumers. Ordinary channel
answers use at most 3,000 UTF-16 units per text chunk or 16,000 serialized UTF-8 bytes per post.
Invocation-local receipts ensure discard and send/delete races revoke only that invocation's
ordinary messages, including ambiguous sends recovered with the original payload and UUID.

An unknown remote send outcome must not create a fresh delivery UUID. Recovery can resend the
same UUID to discover the message reference before deleting it. If the original request never
reached Lark, that recovery may briefly create the message; the API offers no atomic
lookup-by-UUID-and-revoke contract. Keep unresolved revoke intent instead of claiming successful
deletion.

## Validation Boundaries

Focused tests cover callback bot/app/chat/user/message/nonce binding, expiration, single consumption,
permission follow-ups across repeated group checkpoints, same-invocation attribution, sequence
ordering, legacy fallback, source recall, cross-chat receipts, retry UUIDs, send/delete races,
replacement-safe policy skips, ordinary answer formatting and splitting, explicit stream cleanup,
and sensitive SDK logging.
SDK `Client`, `WSClient`, and `EventDispatcher` use isolated loggers with numeric-only summaries and
a per-client HTTP error sanitizer. The SDK's shared HTTP object is never mutated.

The sanitizer retains only allowlisted transport error codes, valid HTTP status, numeric Lark API
code, bounded log ID, and retry timing. DNS failures show `DNS 解析失败 (ENOTFOUND)` rather than an
undifferentiated `Lark request failed`; raw Axios requests, response messages, credentials, and
causes remain excluded. Repeated SDK/adapter wrapping preserves these diagnostic fields.
The adapter's generic GET boundary retries transient DNS, connection, timeout, and HTTP
408/502/503/504 failures at most three times, waiting 500 then 1,000 ms. Each retry repeats only the
failed page with the original request identity and includes token acquisition for that read.
Known API failures, authorization failures, cancellation, and certificate errors are not retried.
Write operations retain their existing delivery and retry semantics.

Live Lark CardKit scopes, card form rendering, recall delivery and remote UUID deduplication still
require an opt-in real bot test; unit tests use the transport boundary, not a remote Lark account.
This work does not restart the daemon.

The channel checks the foreground turn and immutable invocation before cancellation.
`cancelAgentRun(agentId, { expectedTurnId })` rechecks ownership inside the foreground mutation
queue. A delayed recall cannot interrupt a replacement turn.
