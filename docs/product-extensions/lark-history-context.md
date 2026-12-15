# Lark History Context Boundary

History scope is an immutable, event-derived `historyScope`:

- `topic`: the source event has a thread ID or a known root message ID.
- `chat`: the source event legitimately has neither, and no unresolved parent/quote.
- `unresolved`: a parent/quote is known but its topic cannot be established. Reads
  fail with `history_scope_unresolved`; the prompt reports the failure.

A topic without a thread ID permits only messages whose root matches, the known
root, the current anchor, and an explicitly requested quote. Missing membership
never permits other topics. Invalid or older invocation records without explicit
scope fail validation; a new delivery creates a fresh record.

## Local Identity

`PASEO_AGENT_ID` checks routing consistency, not authentication. Provider launch
injects `PASEO_AGENT_IDENTITY`, a signed bearer credential. The read-only history
entry validates it against the persisted invocation's agent ID before selecting
any bot or making a network read. It rejects missing, tampered, wrong-agent, or
wrong-home credentials. There is no credential CLI flag and no identity fallback.

The feature-owned identity helper uses HMAC-SHA256 and a private 32-byte key at
`<paseoHome>/agent-local-identity/signing-key` (directory 0700, file 0600).
Validation only reads this key; it never creates a key in a CLI-selected home.
The key persists across daemon restarts. Credentials remain valid for the agent's
process lifetime while individual invocation records expire after 24 hours.
Deleting/rotating the key invalidates credentials and requires restarting agents.

This protects against plain environment-ID spoofing in **trusted local
processes**. It is not an OS security boundary: a shell running as the same Unix
user can read the key, forge credentials, alter records, or steal bearer proofs.
Do not put credentials in prompts, logs, agent snapshots, or public context.

## Runtime Wiring

1. `AgentManagerOptions.paseoHome` receives the configured home from bootstrap.
   `buildLaunchContext` injects the credential after all environment merges. Missing
   home strips user-supplied credentials; history then visibly fails. Do not use
   provider env or ambient `PASEO_HOME` to configure the issuer.
2. Normalized events retain `parent_id` independently from `root_id`; both
   context creation sites pass it through. Local relays retain source provenance.
   Each pending channel relay captures its frozen bound invocation before prompt
   dispatch. After final delivery, it uses that captured context for the history
   anchor, not the agent's current invocation: a newer turn may already be bound.
   Per-agent preparation and dispatch share one queue; history and storage awaits
   cannot pair an earlier context with a replacement relay. Final answer delivery
   remains outside that queue.
   The generated delivery message ID remains separate from the source anchor.
   A topic ID returned by replying to the source is observed identity; a deferred
   substitute reply does not invent a thread or a root.
3. The context store derives scope; callers do not supply `historyScope`.
   A known parent without a resolved thread/root remains visibly `unresolved`.
   Cutoffs remain milliseconds internally. Root-only API reads send a seconds
   cutoff rounded up, then retain the exact millisecond filter locally.
4. No extension export change is required for CLI validation:
   `runLocalLarkHistory` now accepts `agentIdentityCredential` and validates it
   via `readLarkInvocationContext`. The CLI supplies it from the launch env.
   Existing provider sessions need restarting to receive credentials.

## Slash Commands

Each command turn, including a reused Agent, receives a fresh invocation and up
to 30 complete historical message bodies before model dispatch. The source
message is the cutoff; topic roots are included separately when the topic API
omits them. History input is bounded to 512 KiB and carries an index, pagination
cursor and explicit omission warnings. Reading history fails the turn if the
selected identity or required topic cannot be read. It never widens a topic to
the group. The generated invocation includes the exact `--invocation` CLI
argument so later full-message, card and attachment reads use the same scope.

Personal commands bind `personalCommandExecutionId` instead of a bot identity.
The local CLI verifies the originating execution, Agent, current enabled
configuration, account version, user, region and original source message. It
reads the stored account without running daemon recovery or starting an event
subscription. It checks durable authority again after network reads. Private
chats ignore only a self-ID thread with no root or parent. Real private and group
topics retain their root and thread, with independent pagination for replies and
root messages. Reloaded source roots/threads must match the frozen execution;
missing, changed or newly appearing topics reject the read. A parent without a
resolved topic cannot fall back to chat history. The prompt and later CLI share
the validated scope.

Agent reuse follows the actual root/thread even in private chats. Ordinary private
messages without a topic still share their command/chat session. An Agent with
stored turns in multiple scopes cannot donate its existing context.
Reuse uses the persisted command revision, effective target and prompt, plus the
selected account or bot credential version. Default reply-field enrichment does
not replace a topic's Agent. The full identity snapshot remains frozen per turn
for source and delivery verification; its config hash is not a session revision.

The final `lark_command_current_target` block records the frozen request, source
ID and candidate quote/parent/root anchors. Historical messages and memory remain
references. For a request such as “这个问题回答一下”, the Agent must confirm a
unique anchored question or ask for the missing question. Prompt instructions do
not guarantee model interpretation; validate ambiguous references with actual
provider interactions before claiming that outcome.

Run the real AgentManager/channel wiring checks with
`npm run test:lark-command-history --workspace=@getpaseo/server`. This bounded
native Node test entry avoids Vitest module-loading failures in the large
channel service graph; personal transport and local CLI tests still use Vitest.

Adapter descending-history ordering remains owned by the transport agent.
External Lark and production-provider environment delivery are separate runtime
acceptance checks; local mocked transport tests do not prove those outcomes.
