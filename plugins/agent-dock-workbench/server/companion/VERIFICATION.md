# Companion Migration Coverage

> Historical scoped-stage record. Final integration supersedes the Root Requests and Gaps below: native parent CAS/transfer, global archive veto, startup SDK, floating pet overlay and production typechecks are implemented. See [the current integrated guide](../../../../public-docs/plugins/agent-dock-workbench.md) and the root delivery report for current verification.

Implementation is restricted to `server/companion/**`, `shared/companion.ts`, and
`client/companion.tsx` in the migration worktree. No daemon restart, installation,
commit, core edit, or other domain edit was performed.

## Integration

- Server: `contributeCompanion(server: PluginServerContext): () => void`.
- Client: `CompanionPanel(props: PluginScreenProps)`.
- Typed RPC: `companion.snapshot`, `companion.command`, `companion.pets`,
  `companion.pet_asset`.
- Domain data uses `workbenchDirectory(server)`, including daemon-scoped
  `server.dataDirectory`; tests explicitly inject temporary directories.
- Native SDK only: create, refresh, send, metadata, reload, detach, archive,
  timeline, permission response, provider snapshot. No second daemon or runtime
  adapter is introduced.
- The live service registers the Boards task adapter and removes it on cleanup.
- Open hooks attach coordinator context and tools only to owned native agents.
  Side agents can submit evidence but cannot call the main coordinator tool.
- User-only gates cover main adoption/release, stop/resume consent, watch shell
  authorization, draft delivery, permissions, lifecycle configuration, and
  handoff confirmation/abort. Agent tools cannot manufacture user confirmation.

## Implemented Behavior

- Main adoption, nickname, protection metadata, release and native archive
  notification. Switching main with existing work requires explicit handoff.
  Confirmed user-only takeover transfers released companions' task/watch/draft/
  chat ownership with an item ledger. It preserves task stop/dispatch state,
  draft destinations and confirmations, native IDs and history, without sending
  or resuming anything. Existing-session task adoption rejects former main
  lineage, respects active and queued native work, and maps failures to needs_user.
- Planned/running/review/needs_user/accepted/cancelled tasks. Native agent
  adoption preserves history; release detaches without stopping or archiving.
  Evidence must uniquely cover every acceptance criterion. Rework/reopen,
  active duration, rounds, stop history, archive batches and undo are persisted.
- Hosting/continuation: adopt existing native sessions, resume the same agent,
  restart-safe prepared task dispatch, no automatic recovery of user-stopped
  tasks. Native cancellation and narrowly matched user stop messages persist
  the consent requirement.
- Native side chats with explicit provider/model profiles, keyword routing,
  default profiles, directory validation/precedence, and durable initial and
  subsequent dispatch intents.
- Condition watches: exit 0 fires, exit 1 is a miss, other results are failures;
  one-shot/repeat, interval, timeout, cooldown, expiry, pause, failure signals.
  Task and watch signals reach the native coordinator with stable message IDs.
- Confirmed draft outbox: native messages, GitHub comments and bot Lark replies.
  Native delivery retries use stable message IDs. Ambiguous external delivery
  is not replayed on restart and requires explicit uncertain-result retry.
- Lifecycle metrics from native projected timeline pages and lastUsage,
  incremental durable cursors, completed compaction counts, monotonic age,
  configurable thresholds, rate-limited automatic maintenance, manual
  maintenance, reversible TTL folding, deduplicated stale notices and handoff
  proposals. Maintenance completion matches its actual message, not an earlier
  queued user turn. System handoff briefings do not count as user rounds.
- Generational succession: explicit confirmation, immutable durable briefing
  package, idempotent successor creation/send, atomic transfer of tasks,
  watches, drafts and chats, per-item transfer ledger, read-only file-reference
  index, predecessor retention, packing/create/retirement/briefing failure
  history, retry and restart recovery of confirmed handoffs, pre-commit abort.
  Legacy prepared records reconstruct their ledger from the persisted package,
  not newly added work. Committed ownership never rolls back on briefing failure.
- Recovery audit records replay, reconstruction, deferral and failure. Sent tasks,
  observed adopted turns, maintenance and briefing turns can reconstruct from
  dispatch-matched canonical native history with a turn ID and non-empty reply
  or error. Pagination rejects epoch changes, gaps and stalled cursors. Native
  idle/error, empty queue and no active turn/permission are checked before and
  after history I/O. Unrelated hooks do not consume a pending task's turn ID.
  Deduplication prevents repeated signals or user-round increments. Stopped
  tasks and ambiguous external outbox sends are not replayed.
- Briefing has its own pending/enqueued/completed/failed/interrupted record,
  stable message ID, native turn ID, summary, error and timestamps. System turns
  do not increment user rounds. Explicit retry only retries pending/failed
  delivery, not completed or user-interrupted native turns.
- Retirement is separately tracked. A predecessor with carried native children
  still parented to it is NOT archived, because native archive can cascade.
  Ownership and briefing remain committed, the error is visible/audited, and
  retirement retries after the host/native parent relationship is corrected.
- Chinese panel exposes the above user workflows and native navigation, with
  visible pending/error states and a separate confirmation step.
- Pets: PNG/WebP 8x9 atlas import from a confirmed server file or Base64 ZIP,
  path/size/dimension validation, validation.json failures and used-cell frame
  counts, persisted assets/selection/delete, builtin fallback and state-driven
  sprite animation in the panel. An accessible persistent pet button stays
  outside the scrolling controls and opens the actual native AgentChat with
  permissions and message sending, or native navigation on older hosts. Open
  chat survives snapshot refresh and follows the current main Agent.

## Actual Reference Comparison

References use the downloaded snapshot under
`/Users/bytedance/paseo/agent-dock/apps/server/src/assistant/`, not speculative docs:

- `lifecycle.ts:576-658,718-760`: handoff states, recovery decision and item
  transfer plan distinguish committed work from delivery and user confirmation.
- `lifecycle-service.ts:100-116,909-1018,1020-1155`: recovery, durable package,
  runtime/open tasks, watches, drafts, file refs, lineage, per-item transfers,
  pointer switch and predecessor archive. This port uses a single atomic domain
  ownership/pointer commit instead of copying a second runtime's transaction.
- `lifecycle-service.ts:1157-1198`: actual upstream briefing dispatch records
  `briefingTaskId` and resend avoids already-delivered briefings. It does NOT
  implement a second user-acceptance ceremony. This port records the native
  message/turn instead; model completion is not user acceptance.
- `service.ts:1920-1990`: non-destructive existing-session adoption rejects all
  previous-main lineage and distinguishes pending native work from failure.
- `companion-pets.ts:89-194`: persistent list/import/remove and spritesheet/
  preview assets. The panel implements persistent accessible native companion
  interaction; desktop floating/dragging and standalone preview import are not
  claimed as implemented.

## Verification

44 focused tests: 26 service/native SDK tests, 14 recovery/failure tests,
2 pet package tests, 2 React component tests. State tests perform real filesystem writes and
instantiate fresh services to verify restart behavior. Watch tests execute
real `/bin/sh` conditions. The SDK integration uses real `createPaseoApi` and
`DaemonClient`, with daemon transport methods spied; it verifies native model
selection, task creation/send/stop, maintenance send and successor creation/send.

Fresh verification on 2026-12-12 uses installed dependencies:

From `plugins/`:

```sh
npx vitest run agent-dock-workbench/server/companion --maxWorkers=1
npx tsgo -p agent-dock-workbench/server/companion/tsconfig.json --noEmit
```

Vitest: 4 files, 44 tests passed, exit 0. React-test-renderer emits its existing
deprecation warning, not silenced. Typecheck: exit 2, exactly one imported
Boards diagnostic and no companion diagnostics:

```text
agent-dock-workbench/server/boards/rules.ts(60,27): error TS2322: Type '"plan"' is not assignable to type '"closed" | "needs_user" | "review" | "running"'.
```

From the worktree root (the root lint config must be loaded as root):

```sh
npx oxfmt --check plugins/agent-dock-workbench/server/companion plugins/agent-dock-workbench/shared/companion.ts plugins/agent-dock-workbench/client/companion.tsx
npx oxlint --deny-warnings --format unix plugins/agent-dock-workbench/server/companion plugins/agent-dock-workbench/shared/companion.ts plugins/agent-dock-workbench/client/companion.tsx
```

Formatting and strict lint: exit 0. No lint or type suppressions were added.
The owned tsconfig includes server tests, shared contract and client panel;
imports are checked normally, without shadow declarations or excluded Boards.

## Exact Root Requests

1. Expose a public host-supported native parent mutation:
   `agent.setParent(parent: string | AgentAddress | null, { expectedParent })`.
   `expectedParent` must be a persisted compare-and-set guard, using the native
   parent address rather than plugin metadata. Reject cycles, missing/archived
   parents and unsupported cross-host/workspace relations. Preserve agent IDs,
   provider runtime, queues, permissions, history and stop state. Persist and
   broadcast the changed native parent, expose its capability to plugins, and
   serialize parent changes against archive/cascade. An idempotent successor
   batch or equivalent guard is needed before predecessor archival. This port
   must then reparent carried task/chat native agents and record native transfer
   success before retirement; no fabricated metadata parent is acceptable.
   Current public SDK has create(parent) and detach, but no setParent. Host
   archive cascade is verified in `packages/server/src/server/agent/agent-manager.ts:4840-4885`.
2. Fix the imported Boards type error at `server/boards/rules.ts:60`, aligning
   `"plan"` with the actual Boards lane type. This belongs to the Boards/root
   owner and is not edited or suppressed by the companion contribution.

## Gaps And Boundaries

- No live model-provider turn, real GitHub/Lark send, native/browser full-screen
  walkthrough, or actual production daemon restart was exercised. No claim of
  live acceptance is made. The React test mocks platform primitives; it is not
  a screenshot or native device test.
- `handoff.completed` means domain ownership/pointer committed, regardless of
  briefing delivery or retirement failure. Inspect the separate retirement,
  briefing and per-item records. Even briefing.completed is native model-turn
  completion or audited matched-history reconstruction, never user acceptance.
- Native existing child-parent edges are not reassigned during succession:
  domain ownership changes, native IDs/history remain. Retirement is deferred
  for carried children still parented to the predecessor until Root Request 1
  is available. The old native session is therefore not guaranteed read-only.
- Canonical history has no authoritative terminal outcome. Reconstruction is
  explicitly audited observation, not a recovered provider completion hook.
  Missing dispatch/turn identity, an epoch change, a queued/active turn, an empty
  response or unmatched errors stay unresolved for inspection. In particular,
  an adopted queued session without an observed turn ID cannot be guessed.
- Global manual archive veto is not provided by the plugin API. The panel
  refuses main archive; native archive notifications release/pause coordination.
  Root owns bootstrap auto-archive and idle-cleanup protection using metadata.
- Pets are panel-based, not a movable floating desktop sprite. Pointer dragging,
  hover speech bubbles, remote catalog/download UI and separate preview-image
  import are absent. Image validation checks package/header/atlas contracts,
  not a full decoder or PNG chunk CRC audit.
- Lifecycle uses native projected events rather than the reference ACP stream
  segmentation. It does not copy a second runtime's counters or provider store.
- No hosted external chat/channel migration is implemented here; those belong
  to the other domain contributions.
- Owned typecheck remains blocked by the exact imported Boards diagnostic above;
  a passing full-repository typecheck is not claimed.
