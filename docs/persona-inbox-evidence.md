# Persona Inbox Evidence

## Scope

Implemented in `packages/server/src/server/personal-inbox/` and
`packages/protocol/src/personal-inbox.ts`. Uses the existing synchronous
`DaemonDatabase` transactions and append-only `personalInboxSchema` migrations.
No shared registry, bootstrap, UI, connector, package manifest, or generated file
was edited. No install, commit, deployment, or shared daemon restart was performed.

Behavior references were read from `/Users/bytedance/paseo/persona`, not copied:

- `persona/server/internal/connectorwire/inbox.go`: stable thread identity, source
  position, original location, media and opaque source metadata.
- `persona/server/internal/assistantwire/inbox.go` and `inbox_reconcile.go`:
  processing operations and exact Undo handles.
- `persona/server/internal/extmgr/inbox_reply.go`: durable pre-send claims and
  uncertain-result no-resend semantics.

## Public API

Import `PersonalInboxService` from `personal-inbox/service.js` and register
`personalInboxSchema` from `personal-inbox/schema.js` with the parent database.
The parent must supply authenticated `ownerId`/`scopeId`, not accept their authority
from an untrusted client. All reads and writes are scoped by both fields.

| Parent use                               | Service methods                                                          |
| ---------------------------------------- | ------------------------------------------------------------------------ |
| Connector store contract, unchanged      | `getCursor`, `ingestBatch`                                               |
| List/detail and original content         | `list`, `listPage`, `get`, `getVersion`                                  |
| Version and operation history            | `history`, `historyPage`, `journal`                                      |
| Rules/folders/mute/manual classification | `getSettings`, `configureRules`, `folders`, `createFolder`, `updateItem` |
| Draft and Undo receipt                   | `saveDraft`, `saveDraftWithReceipt`, `updateItemWithReceipt`             |
| Processing and groups                    | `batchDone`, `merge`, `undo`, `unmerge`                                  |
| Todo integration                         | `convertToTodo`, `getTodoLink`, `todoSources`                            |
| Original-channel actions                 | `reply`, `forward`, `getOperation`, `reconcileDelivery`                  |
| AI classification and summary            | `retriage` (also consumed automatically by `ingestBatch`)                |
| Follow-up custody and auto-forward       | `followup`, `getFollowup`, `followups`, `reconcileFollowup`              |

`getCursor` remains synchronous. `ingestBatch` still returns a Promise of
`{ ingested, replayed }`; existing connector-runtime callers need no change.
Existing item-returning mutations remain synchronous and return the item.
The new `*WithReceipt` methods return `{ item, actionId }` for an Undo button.
`listPage` returns `{ items, nextAfterKey }`; `historyPage` returns
`{ entries: [{ sequence, event }], nextBeforeSequence }`. `journal` accepts
`afterSequence` and `limit`. Wire schemas are pure and additive; origin raw data
and attachment metadata are optional. No RPC registration is claimed here.

## State Contracts

- Origin keys are JSON tuples `[kind, account, item]`. Source version tokens and
  cursors are opaque. Adapters must emit events in chronological order;
  equal timestamps are accepted in input order, older timestamps rejected.
- Immutable versions contain JSON-compatible raw content and attachment
  references. Replays cannot replace raw data or attachments. Optional undefined
  fields are normalized before storage. Attachment bytes remain source-owned;
  this subsystem does not download them or make expired URLs permanent.
- Classification precedence is manual override, first matching ordered rule,
  injected AI, then FYI. AI failure aborts the batch rather than silently guessing.
  Clearing an override applies current rules, or restores a cached same-version
  AI result. A new overridden version does not reuse an older AI decision; absent
  a matching rule, clearing it falls back to FYI without an implicit AI call.
- Source items, version history, journal, and cursor commit in one transaction.
  Classification runs outside it, followed by settings/item revision validation.
  Multiple versions and duplicate events for one origin can share a batch.
- Mutations accept optional `expectedRevision` in addition to `expectedVersion`.
  Parent UI should always send both. Undo always verifies the stored post-action
  revision and source version, even when the caller omitted a revision guard.
  Any stale target rejects the whole Undo. Done/merge action IDs are replay-safe
  and cannot be reused for a different request. An old Done replay returns its
  receipt without completing newer content.
- Merge requires explicit targets for every existing group member, at least two
  roots, and at most twenty sources. Strict `undo` restores the prior snapshots.
  `unmerge` is the separate membership-only split-back: it preserves newer source
  content and manual settings, invalidates Done/drafts, and rejects membership
  taken over by another merge. Rules/folder creation and external effects are not
  undoable. Undo cannot unsend a message or delete a remote Todo.

## Injected Adapters

`InboxTodoAdapter` and `InboxDeliveryAdapter` are exported from `service.js`.

Todo's `ensureTodo` must atomically create-or-find by the supplied scoped origin
`idempotencyKey`, and retain the supplied Inbox backlink in the task subsystem.
Inbox persists the reverse link independently of source versions or merges.
Conversion does not mark Inbox Done. A failed/unfinished conversion can call
`ensureTodo` again with the same key after reopen; this is safe only under that
adapter contract. Post-adapter SQLite failures leave a durable claim for recovery.

Delivery's `authorize` must resolve the supplied **original** `permissionRequestId`
against the original Agent/channel request, source account, content, recipients,
owner and scope. `send` must enforce that same permission at dispatch. A boolean
from an Inbox-local approval is not sufficient. Forward also requires destination.
The revision is checked again after asynchronous authorization and before claim.

The claim commits before `send`. Claimed and unknown operations never dispatch
again, including after a process reopen. An unresolved operation also blocks a
new action ID on the same origin. Thrown exceptions or invalid adapter replies
are unknown; only explicit `failed` results guarantee no remote effect and allow
a fresh-permission retry. SQLite failure after sending leaves the claim intact.
Optional `reconcile` is a read-only receipt lookup: only positive proof of success
settles uncertainty. Absence never releases a claim or sends again. A late Todo
failure cannot overwrite an already successful result.

`InboxClassifier` is the injected model. It returns `{ tier, reason, summary?, urgent? }`
and is also asked again by `retriage` for open `needs_you` items whose tier was not
produced at the current `INBOX_TRIAGE_REV`. Classification precedence is now
manual, ordered rule, injected model, connector `sourceTriage`, then FYI. A
connector tier (`tier !== "model"`) is provisional and can be re-sorted by `retriage`.

`InboxFollowupAdapter` runs the follow-up custody pass. `matchWaiting` resolves the
existing open waiting tasks/Agents for an item; `deliver` forwards to one target and
returns `succeeded | failed | unknown`; optional `reconcile` is the read-only receipt
lookup for unknown outcomes. Each target forward is its own version-bound
`kind: "followup"` external operation, so it reuses the same claim/unknown/no-resend
ledger as replies and forwards. A new source version mints a fresh follow-up and never
replays an older one; only `failed` (explicit no-effect) retries, and only positive
receipt proof settles `unknown`. Source-change settlement (`event.settlement`) marks
the item done at ingestion.

The generic Channel transport binding is in
`connector-runtime/channel.ts` (`createConnectorChannelBinding`,
`ConnectorChannelTransportFactory`). It resolves only the original Lark/WeCom
transport for a source identity and wraps the existing `createConnectorChannel`
capability enforcement (threads/files/approvals) — it never mints a second transport.

## Verification

Focused tests use physical temporary SQLite files, close/reopen them, and remove
only their own fixtures. SQLite triggers simulate post-adapter persistence failure.

Run from the worktree root:

```bash
./node_modules/.bin/vitest run --config packages/server/src/server/personal-inbox/vitest.config.ts packages/server/src/server/personal-inbox/service.test.ts packages/server/src/server/personal-inbox/external.test.ts packages/server/src/server/personal-inbox/classification.test.ts packages/server/src/server/personal-inbox/followup.test.ts --maxWorkers=1
./node_modules/.bin/vitest run --config packages/server/src/server/connector-runtime/vitest.config.ts packages/server/src/server/connector-runtime/channel.test.ts packages/server/src/server/connector-runtime/github-connector.test.ts packages/server/src/server/connector-runtime/channel-binding.test.ts --maxWorkers=1
./node_modules/.bin/tsc -p packages/server/src/server/personal-inbox/tsconfig.json --noEmit
./node_modules/.bin/tsc -p packages/server/src/server/connector-runtime/tsconfig.json --noEmit
npm run lint -- packages/server/src/server/personal-inbox packages/server/src/server/connector-runtime packages/protocol/src/personal-inbox.ts
```

Final verification on 2026-12-12:

| Check                     | Result                                                                                                                                                                                                                           |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `service.test.ts`         | 20 passed: immutable origins/raw/media, replay, cursors, isolation, classifier failure, ordered rules/manual reset, folders/mute/history, revisions, Done/Undo, nested merge/split-back and mutation receipts                    |
| `external.test.ts`        | 12 passed: idempotent bidirectional Todo links, reopen/partial-write recovery, concurrent results, original permission, revision revalidation, known failure retry, durable claims, unknown no-resend and receipt reconciliation |
| `classification.test.ts`  | 4 passed: model summary/urgent/triageRev, connector `sourceTriage` fallback, retriage re-sort once, invalid connector tier rejection                                                                                             |
| `followup.test.ts`        | 5 passed: source settlement, partial failure custody, manual override idempotency, new-version no-replay, unknown no-resend + receipt reconciliation                                                                             |
| `channel-binding.test.ts` | 2 passed: thread/approval/file through original transport, non-original transport rejection                                                                                                                                      |
| Isolated TypeScript check | Passed for personal-inbox and connector-runtime, including new test files and protocol source                                                                                                                                    |

Parent RPC/UI registration and live provider permission,
delivery and task-adapter integration remain outside this exclusive-file scope.
No real message was sent and no real Todo was created during these tests.
