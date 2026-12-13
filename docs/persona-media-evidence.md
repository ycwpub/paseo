# Persona Personal Media Evidence

Scope: `packages/server/src/server/personal-media/**` and
`packages/protocol/src/personal-media.ts`. Parent RPC, bootstrap, UI, native
capture, and live platform integration are intentionally outside this change.
No installation, commits, or shared daemon changes are authorized.

## Implementation Checklist

- [x] Real temporary SQLite/media tests: ACK/replay, revisions, pause/bookmarks,
      final transcript, speakers, minutes, tombstones, offline sync.
- [x] Day block cache/late invalidation/gaps/confirmed actions and multi-source
      week reviews with timezone schedules and injected voice.
- [x] Urgent call rules/count/spacing/pickup/fallback/cancellation.
- [x] Subscription recipes/cursors/poll/push/health/video attachments.
- [x] Structured minutes actions, authoritative material references and correction races.
- [x] Typed Todo/Assistant weekly facts and persistent per-day multi-source digests.
- [x] Bound call events/ring timeout and known-unavailable fallback.
- [x] Things recipes/grouping/read/settlement and independent Inbox/KB receipts.
- [x] Scoped typecheck, tests, API handoff, evidence/gaps and attribution.

## Design

Use the existing `DaemonDatabase` and an append-only `SchemaModule`; media bytes
are written privately, fsynced and atomically published before acknowledgement.
All entity mutations compare revisions inside transactions; deletion leaves a
permanent tombstone and all asynchronous results recheck the source revision.
Bound lists, payloads, and batches. Keep external effects behind injected,
permission-aware existing-service adapters with durable idempotency keys and
visible uncertain/failed outcomes. Do not start another scheduler or worker.

Tests precede implementation; each subsystem is verified separately before the
final scoped test/typecheck run.

## Verification (2026-12-12)

Worktree: `/private/tmp/paseo-persona-parity-20261212`.
All tests use actual temporary SQLite databases and private files, not an
in-memory database or the shared daemon. External-service ports are injected
test adapters; this is not evidence of live speech, telephony, or delivery.

Commands, run from the worktree:

```sh
node_modules/.bin/vitest run --config packages/server/src/server/personal-media/vitest.config.ts
node_modules/.bin/tsgo --project packages/server/src/server/personal-media/tsconfig.json
npm run format:check:files -- packages/server/src/server/personal-media packages/protocol/src/personal-media.ts docs/persona-media-evidence.md
npm run lint -- packages/server/src/server/personal-media packages/protocol/src/personal-media.ts
```

Results: 65 tests in 7 files passed; scoped TypeScript, lint and formatting checks
passed. The 21 parity tests include append-migration upgrade from the original
two migrations, SQLite reopen with real media, persistent weekly cache reuse,
source corrections, typed API dispatch, event replay/cancellation races and
independent destination delivery/reconciliation. No full-repo
build, native build, installation, commit, or daemon restart was performed.

| Evidence                                                                                                                                                                                                                                                                                                                                    | Tests                                                           | Implementation                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Private bytes before ACK, stable duplicate and concurrent ACKs, real SQLite reopen, revisions, pause/bookmark, authoritative transcript/speaker correction, immutable minutes versions, late transcription/minutes rejection, tombstones and offline replay                                                                                 | `recordings.test.ts` (7)                                        | `recordings.ts`, `schema.ts`, `store.ts`                                                                |
| Unchanged hourly blocks reused; changed blocks/speaker names recomputed; bulk invalidation beyond 1001 reviews; late-result rejection; gaps; explicit action confirmation and single claim; partial weekly sources; selected-source coverage; DST gaps/ambiguity; schedule overlap, concurrent claims and late cancellation; injected voice | `reviews.test.ts` (12)                                          | `reviews.ts`, `invalidation.ts`, `time.ts`                                                              |
| Thresholds/quiet hours, per-rule daily attempt ledger across local days and database reopen, count/spacing, single dispatcher, pickup device claim, fallback once, cancellation and uncertain late stop with retained provider ID, verified recovery                                                                                        | `urgent-calls.test.ts` (9), reopen case in `recordings.test.ts` | `urgent-calls.ts`, schema migration 2                                                                   |
| Read-only schema-checked recipes, safe structured paths, atomic pages/cursors, cursor-cycle pause, snapshot dedup without timestamps, push replay, video metadata, partial delivery, late poll/delete/replacement races, bounded recovery, immutable source identity                                                                        | `subscriptions.test.ts` (10)                                    | `subscriptions.ts`                                                                                      |
| Mandatory authorization and trusted owner, bounded lists/encoded responses, media transport reading real files, schema-validated CRUD, health and tombstone sync                                                                                                                                                                            | `api.test.ts` (4)                                               | `api.ts`, `index.ts`, protocol `personal-media.ts`                                                      |
| Durable uncertain receipts, retained known result, provider-only reconciliation without resend, unresolved claims remain blocked                                                                                                                                                                                                            | `effects.test.ts` (2), reopen case in `recordings.test.ts`      | `effects.ts`, `store.ts`                                                                                |
| Structured actions/material citations, model-free Todo/Assistant facts, corrected-day cache reuse, missing-model degradation, typed deletion redaction, call events/timeouts, destination grouping/state/reconciliation, migration/reopen and authorized API dispatch                                                                       | `parity.test.ts` (21)                                           | `recordings.ts`, `reviews.ts`, `weekly.ts`, `urgent-calls.ts`, `subscriptions.ts`, appended migration 3 |

## Spec Gap Completion

Minutes retain `structuredActions` (`id`, `what`, `owner`, verbatim `deadline`,
optional `dueDate`, citations), `points`, `decisions`, `openQuestions`, and
`references`, while retaining legacy string `actions` and numeric `citations`.
`recordings.materials` replaces the authoritative material snapshot with an
expected revision; duplicate material/action IDs, invented references and invalid
transcript/material citations are rejected. Transcript timestamps are checked
against the cited segment. Material edits increment source and entity revisions;
late generated minutes cannot publish. Minutes are immutable versions, not Todos:
no task is implicitly created. Capture adapters supply actual material metadata
and bounded extracted text; the module does not fetch supplied URLs.

`ReviewPorts.todos` returns typed IDs, title, state, project, creation/update/close
times. Completion counts done Todos closed within the local week; creation counts
new Todos; stuck means an open Todo unchanged for at least seven elapsed days at
the window's end. Project effort counts each Todo once if created, closed, or
open-and-updated in the week, sorted by count. `assistantMessages` returns stable
IDs and timestamps for the owner's messages, not every role in a conversation;
rhythm bins these by local day/hour. These four typed pages require no model.
Selected source failures/off states remain visible through `sources`.

Multi-source content is condensed into reusable per-local-day digests; the weekly
narrative is cached separately over their signatures and typed facts. Source
selection, timezone, content, corrections, and failure state participate in cache
keys/signatures. Unchanged days and narratives survive service and database
recreation; a corrected day recomputes only that digest and the narrative. Current
sources are reread to detect changes, not always re-summarized. External collectors
are reread before publication; a changed snapshot aborts without persisting cache.
Untimed legacy facts enter the first digest but do not create timeline coverage.
Missing-model failures do not cache fabricated notes or discard factual pages.
Deletion clears caches and redacts pages/digests in current and historical sync
payloads. Identical refreshes preserve manually edited weekly summaries; changed
source facts regenerate them. No separate digest worker is introduced.

Calls accept authenticated attempt/provider-bound events with stable event IDs:
`missed`, `declined`, `ring_timeout`, `answered`, `failed`. Replay conflicts and
provider mismatches fail closed. Missed/timeout/failed events schedule a retry
after spacing; decline schedules fallback rather than another dial. Explicit
`ringTimeoutMs` separates waiting for a ring from retry spacing. For compatibility,
rules omitting it retain legacy spacing-based behavior; new parent-created rules
must set it. Verified `availability: unavailable` bypasses dialing and falls back
once. Ambiguous availability/dial errors become blocked `unknown`, never a blind
resend. Terminal pickup/cancellation and late results cannot be resurrected; late
provider IDs still bind to the attempted call for event checks and compensation.

Subscriptions add `things` recipes with stable item IDs, `thing`/`thread`/`source`
grouping and original `sourceId`/`sourceItemId`/thread/thing identities. State edits
compare the content signature; `read` and `settled` are durable, independent of
content and delivery. Source corrections preserve local state and cannot silently
rebind an existing item ID. Inbox/KB each have a signature-bound claim and receipt;
unknown Inbox delivery does not block KB and neither is blindly retried. Verified
effect reconciliation adopts each destination's receipt without sending again.
Legacy subscriptions without `destinations` retain the single delivery adapter.
Group metadata and original identity reach the destination adapter; this module
does not impersonate the subscription wrapper as the original message source.

## Parent Handoff

Import from `server/personal-media/index.ts`. Register `personalMediaSchema` in
the parent's existing `DaemonDatabase` module list before constructing these
services. Construct `PersonalMediaStore`, `RecordingService`, `ReviewService`,
`UrgentCallService`, and `SubscriptionService` against the same database, then
construct `PersonalMediaApi`. The protocol package's existing wildcard export
supports `@getpaseo/protocol/personal-media` once the parent builds the package.
Scoped tests/typecheck resolve the new source directly and do not generate
shared protocol artifacts.

`PersonalMediaRequests`, `PersonalMediaResponses`, `PersonalMediaMethod`,
`PersonalMediaInput<M>`, and `PersonalMediaOutput<M>` are the bounded typed
registry. `api.request(context, method, input)` is typed; `api.dispatch` validates
untrusted JSON. The parent derives `context.ownerId` from an authenticated
connection; caller-supplied conflicting owners are rejected. `authorize` is
mandatory for every method, including reads, push ingestion, call dispatch,
schedule creation, confirmation, and reconciliation. The services are internal,
not separately exposed unauthenticated endpoints.

Available method groups: recordings create/get/list/title update/append/range
read/segment list/control/bookmark/finalize/transcript correction/delete,
offline create/control replay; minutes save/generate/version list; entity sync;
day/week reviews get/list/update/delete/confirm action/voice; timezone schedules
create/get/list/delete; urgent rules CRUD and calls create/get/list/dispatch/
pickup/cancel/delete/reconcile; subscriptions CRUD/poll/push/items/delivery/
health/read-only poll recovery/verified-delivery adoption; effect health and
provider reconciliation. `reviews.schedule` aliases schedule creation. Minutes
versions are immutable; save creates a new version. Schedule edits require
canceling the old event and creating a new ID, avoiding uncertain calendar
updates. Deleted IDs are permanent tombstones.

New methods requiring parent registration in both request and response registries:

```text
personal_media.recordings.materials
personal_media.calls.event
personal_media.subscriptions.groups
personal_media.subscriptions.item_state
personal_media.subscriptions.destination_health
```

Existing `minutes.save/generate`, `reviews.week`, subscription create/update/poll/
push/deliver and `subscriptions.reconcile_deliveries` support the additive fields.
`groups` returns groups within the requested item page; paginate all items to
build a complete cross-page group. `destination_health` exposes current content
signatures and each destination's status/receipt. State edits do not mutate the
subscription configuration revision or delivery claims; consumers refetch items
after mutation, rather than expecting a new entity-sync revision for each item.

Limits: list/sync/delivery pages 1-100; offsets 0-100000; encoded requests,
responses and persisted entity payloads at most 2 MiB. Reduce page size if a
large page exceeds the byte limit. API base64 segments and range reads are at
most 1 MiB; direct trusted capture accepts at most 16 MiB per segment. Capture
positions span at most 48 hours; transcript/review source processing is capped
at 5000 segments/lines and 1000 candidate recordings with explicit limit errors.
Push/poll pages contain at most 100 items and each item at most 20 attachments.
No path is accepted from a client or returned by the wire API.

## Adapter Contract

Use existing Paseo transcription, AI, calendar/task, voice, telephony,
notification, and tool services through the exported ports. Adapters enforce
their own provider permissions, bounded timeouts, and cancellation. Stable
effect keys must reach provider idempotency storage; local claims alone cannot
prove exactly-once effects across network failures.

`TranscriptionPort` receives private segment paths and returns final lines and
speakers. `MinutesPort` receives the authoritative recording and returns cited
minutes. Both reject late results through a transactional revision/tombstone
check. `ReviewPorts` summarize cited lines and collect explicitly selected
weekly sources; each collector must return an owner-scoped stable snapshot,
namespace citation IDs, and timestamp facts when they represent coverage.
Untimed facts do not fill coverage gaps. Recording sources have local
transactional late-change detection; external snapshots are compared again before
publication, but provider changes after that read require adapter versioning and
the next refresh. Actions remain proposals until explicit confirmation. Voice and
scheduling are requested effects, not independent background loops.

Parent adapter requirements for the new APIs:

- Supply `todos` (including older open Todos for stuck analysis) and
  `assistantMessages`; owner-scope and deduplicate them by stable ID. Use explicit
  `closedAt` for completion and only owner-authored Assistant messages for rhythm.
  Generic collectors remain available for chats, projects, mail, minutes and other
  content sources. Render typed pages/digests and visible source errors.
- Bind call events to a verified provider webhook/device identity under
  `authorize`, not arbitrary authenticated client JSON. Events arriving before
  a dial response binds its external ID are rejected with `CALL_EVENT_MISMATCH`;
  the adapter must queue/retry the same event after that binding. Supply bounded
  availability/dial/stop/fallback adapters and tick `dispatch` using the existing
  scheduler. `unknown` requires provider lookup/reconciliation, not resend.
- Route `SubscriptionPorts.deliver` by `destination`; retain original `item`
  identifiers, `sourceId`, `subscriptionId`, `groupBy` and `groupKey`. Inbox and KB
  adapters must propagate the distinct idempotency keys to their own durable
  storage. Map read/settlement edits to the requested source item deliberately;
  local state changes are not evidence of a remote Inbox settlement.
- Connect captured shared materials to `recordings.materials`; map Persona
  `Who/By/DueDate` to `owner/deadline/dueDate` and seconds to millisecond citations.
  Explicit task confirmation belongs to a permission-checked parent action.

Supply `cancelSchedule` for calendar cancellation. Deleting an already-created
event fails closed when this adapter is absent. Late event results after source
change/deletion are compensated when possible, otherwise retain an uncertain
receipt/provider ID. Calendar rollback and call stop can fail externally; a
local canceled/deleted state is not proof the provider stopped its action.

`SubscriptionPorts.catalog` must accurately label read-only tools and expose
their input schemas; `runTool` must not implement hidden writes. Recipe paths
are parsed structurally and reject prototype traversal. Attachments are HTTPS
metadata only, including `video/mp4`; collection does not fetch or render media.
The parent authenticates webhook/device push senders and restricts their source
through `authorize`.

`EffectReconciliationPort.probe` only queries the original provider by the
durable key; it must not resend or invent a receipt. A verified result can be
adopted by action confirmation, schedule creation, call reconciliation, or
subscription delivery reconciliation. Unresolved outcomes remain `unknown`.
Health exposes receipt keys/statuses without private bodies. Abandoned
`claiming` effects do not automatically retry after restart; the parent/provider
must establish abandonment before probing. Read-only poll recovery is safe to
retry and rejects the original poll's late result. No second scheduler, worker,
or daemon is started by this module.

## Remaining Gaps

- Parent bootstrap/RPC registration, authenticated adapters and scheduling
  ticks, native capture/offline client queue, UI, attachment playback, and live
  platform acceptance remain for the parent. This module is not installed.
- Media files and their immediate directory are fsynced before an ACK and
  SQLite changes commit first. Existing `DaemonDatabase` uses
  `PRAGMA synchronous=NORMAL`; this work does not change shared policy or prove
  whole-machine power-loss durability. Tests close/reopen SQLite, not kill a
  production process or simulate filesystem/power failure.
- Initial revision/state validation avoids ordinary rejected uploads. A
  revision race or process failure after file publication but before database
  commit can leave an unreferenced digest file. Deletion removes the recording
  directory and late deleted uploads remove their file, but automated bounded
  orphan/temporary-file maintenance still belongs to the parent. Do not delete
  candidate orphan files while capture uploads are in flight.
- Logical deletion redacts historical sync payloads and stored content and
  removes media files; it is not cryptographic erasure of SQLite free pages,
  WAL, filesystem snapshots, or backups. No encryption-at-rest claim is made.
- No generic provider adapter can establish an unknown remote outcome without
  a provider lookup/idempotency contract. Those outcomes stay visible and
  blocked rather than receiving blind retries.

## Reference

Local snapshot: `/Users/bytedance/paseo/persona` (not a fetched current revision).
Behavior references: `server/internal/modules/recording/meeting_capture.go`,
`server/internal/recordingwire/minutes.go`,
`server/internal/modules/recording/writers/day_recap_write.go`,
`server/internal/modules/weekly-review/build.go`,
`server/internal/modules/weekly-review/digest.go`,
`server/internal/assistant/urgentcall/urgent_call_loop.go`,
`server/internal/subscriptions/push.go`, `recipe.go`, `types.go` and
`docs/extensions/subscriptions.md`.

These are behavior/design references, not an assertion of exact Persona wire,
visual, native-capture, or Go-runtime equivalence. In particular, Paseo uses
SQLite owner/revision checks and injected existing services rather than copying
Persona's PostgreSQL/module runtime. Reference anchors include capture ACK
decoding, `speakerContextHash`/`dayChunks`/recap notes, weekly `pagesOf`/
`sourcesOf`, urgent `urgentRetry`/`callAfter`, and subscription `Push`.
New source anchors: `MinutesAction`/`MinutesReference`, `pagesOf`/`effortPage`/
`rhythmPage`, `digestFor`/`weekDigests`, `mapItem`, destination marks and
`InboxGroup`. Paseo does not copy Persona's full minutes overview/debates,
35-day digest pruning/background precomputation, reminder cadence, connector
baseline/catch-up policy or exact wire representation.

Reference snapshot SHA-256 pins:

```text
meeting_capture.go     cff67cbe79bd4352e696928e2bef9556cab4ad451e6898ccbaafd3c9de4399de
recordingwire/minutes.go f233b737204c970da9404a39a4fd6ed24e7511be3a0b50adb0076e54f9d8e643
day_recap_write.go     ff6c249112bdd288e2c6ff86e1199209e1b8f38fb44d93ab15ac46f28ea34308
weekly-review/build.go 3fa540cd7fd2395ce6f676451dad36514d9c3977633ef5eea208b42a0337562a
weekly-review/digest.go 3b1ecf5beff7d9acff0cbd851ca6fa63799a6d896f9322584592f01b80e4b48c
urgent_call_loop.go    1150a74d520ee71aa2082f9c4cfe39fe997e34ae728f30f9d83cf6baf7a70d90
subscriptions/push.go e9689ac8fb16a2b8f9fe58fa94d82c24c0409759fbe70234364ca60cfa997425
subscriptions/recipe.go f7984a7294421fa20a9328713e85b2d2316a82491626d8a9b6e42285eb0212ea
subscriptions/types.go e1d8991b48f16b279b0ac6b201414df2e7613dc1843087a310911e645dc58458
extensions/subscriptions.md 61473e2b2edd4fc8458df590a9c74ab4000cf733fc010d0bcf5923d60fcc286a
LICENSE               ff206858355ae9821d3e1f12638072db0ee4450a0e7df6931d62bf55d952e33f
```

Implementation is TypeScript for Paseo, not a copied Go runtime. Attribution:
Persona, https://github.com/nwverse/persona, Copyright (c) 2026 nwverse.
Persona is MIT licensed. Its notice is retained below for reference-derived work.

MIT License

Copyright (c) 2026 nwverse

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
