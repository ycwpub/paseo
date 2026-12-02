# Lark Conversation Transport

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
  source message so a delayed skip cannot revoke a replacement's card. Discard cancels its captured
  binding before awaiting revocation and removes it only if it still owns the map entry afterward.
  Await source-scoped `release` after completion and `close` during channel stop.

Final routing remains the existing user directive, bot mention routing, substitute disclosure,
human mention prefix, thread bookkeeping, local substitute relay, and task completion sequence.
Incomplete routing markers and policy-skip markers never enter streamed content. Private answers
and AI-filtered processor answers remain buffered until policy acceptance.

## Recovery

Busy-agent relays remain in the channel's server-owned FIFO. `getStatus` and
`channel.lark.status_changed` expose an optional `queuedMessages` snapshot containing only Agent
ID, bot ID, source message ID, display text, and creation time. Enqueue and dequeue publish the
snapshot. Never expose relay credentials, participants, or invocation prompts.

The composer mounts `LarkRelayQueue` above the input and filters the shared channel snapshot by
Agent. It shows the message text with a “Lark · Queued” label and removes the row when the server
dequeues it. Settings and the composer share `useLarkChannelStatus`; reconnecting or mounting a
conversation refreshes the authoritative snapshot. Older status snapshots without this optional
field produce an empty list, and hosts without Lark channel support receive no status request.
These rows do not enter the local composer send queue or expose its edit/reorder/remove/steer
actions. The server retains FIFO dispatch and invocation attribution.

`LarkConversationTransport` exposes `send`, `sendText`, `startStream`, `getReceipt`, `revoke`,
`recoverRevocation`, and `isSourceRevoked`. A delivery target binds bot, app, destination chat,
stable delivery ID, original source message and, for relay delivery, original source chat.

Receipts in `channels/lark-delivery-receipts.json` contain UUIDs, digests, message/card references,
status and timestamps, not prompts or credentials. One daemon owns the file. Terminal receipts
expire after seven days; pending sends and revocations are preserved. Both receipt collections are
bounded at 5,000. Active streams and invocation bindings are bounded at 512; streaming retains one
in-flight write and one replaceable snapshot. A final answer exceeding the card limit revokes its
partial card and uses the existing text splitter.

An unknown remote send outcome must not create a fresh delivery UUID. Recovery can resend the
same UUID to discover the message reference before deleting it. If the original request never
reached Lark, that recovery may briefly create the message; the API offers no atomic
lookup-by-UUID-and-revoke contract. Keep unresolved revoke intent instead of claiming successful
deletion.

## Validation Boundaries

Focused tests cover callback bot/app/chat/user/message/nonce binding, expiration, single consumption,
permission follow-ups across repeated group checkpoints, same-invocation attribution, sequence
ordering, legacy fallback, source recall, cross-chat receipts, retry UUIDs, send/delete races,
replacement-safe policy skips, stream cleanup, and sensitive SDK logging.
SDK `Client`, `WSClient`, and `EventDispatcher` use isolated loggers with numeric-only summaries and
a per-client HTTP error sanitizer. The SDK's shared HTTP object is never mutated.

Live Lark CardKit scopes, card form rendering, recall delivery and remote UUID deduplication still
require an opt-in real bot test; unit tests use the transport boundary, not a remote Lark account.
This work does not restart the daemon.

The channel checks the foreground turn and immutable invocation before cancellation.
`cancelAgentRun(agentId, { expectedTurnId })` rechecks ownership inside the foreground mutation
queue. A delayed recall cannot interrupt a replacement turn.
