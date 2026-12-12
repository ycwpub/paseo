# Owned Migration Verification

> Historical scoped-stage record. All four root integration requests below are now connected: global presence, ready SDK startup, raw ingress/task adapter and authoritative native recovery/Lark cards. See [the current integrated guide](../../../../public-docs/plugins/agent-dock-workbench.md) and the root delivery report for current verification.

Date: 2026-12-12. Worktree: `/private/tmp/paseo-agent-dock-migration-20261212`.

Scope: ONLY `client/{boards,router,notifications,recovery}.tsx` and `server/{boards,router,notifications,recovery}/**` under `plugins/agent-dock-workbench`. Root entry points, shared schemas, host packages and other owners' modules were not edited in this task.

## Results

| Check                                | Observed result                                                                             |
| ------------------------------------ | ------------------------------------------------------------------------------------------- |
| Owned oxlint                         | Exit 0, no diagnostics                                                                      |
| Plugin tsgo                          | Exit 0, no diagnostics                                                                      |
| Focused implementation AND test tsgo | Exit 0, no diagnostics; explicitly includes test files excluded by the normal plugin config |
| Focused Vitest                       | Exit 0; 13 files, 73 tests passed                                                           |
| Suppression scan                     | No eslint/oxlint disable, ts-ignore or ts-expect-error directives in owned code             |

Run from the worktree root with the existing dependencies:

```sh
./node_modules/.bin/oxlint --format unix plugins/agent-dock-workbench/client/{boards,router,recovery,notifications}.tsx plugins/agent-dock-workbench/server/{boards,router,recovery,notifications}
./node_modules/.bin/tsgo -p plugins/tsconfig.json --noEmit --pretty false
./node_modules/.bin/tsgo -p plugins/agent-dock-workbench/server/boards/tsconfig.tests.json --noEmit --pretty false
./node_modules/.bin/vitest run plugins/agent-dock-workbench/server/{boards,router,recovery,notifications} --maxWorkers=1
```

## Concrete Evidence

- `boards/panel.test.tsx`: eight DOM tests drive the ACTUAL `BoardsPanel` drag handlers. Cross-column card moves, same-column reorder, ordered multi-selection, backward/forward column reorder, untrusted/canceled/stale/busy rejection and native button fallback are covered. Drops explicitly send `applyAction: false`; no external actions are dispatched by the gesture.
- `boards/rules.test.ts`: planned non-closed tasks match `plan`; a closed planned task matches `closed`. Explicit schema-derived task-state typing fixes the old `rules.ts` union error without suppression.
- `notifications/presence.test.ts`: registration works with no panel, rejects visible-but-unfocused and hidden-but-focused states, heartbeats, releases independently across clients, handles native AppState and stops listeners/timers.
- `notifications/panels.test.ts`: panel saves and failure receipts use typed RPC, registration presence survives panel unmount, and recovery acceptance is not described as completion.
- `recovery/contribute.test.ts`: a persisted open turn produces a pending-confirm record during registration startup with a supplied API, without hooks or RPC. Existing recovery tests cover disk/timer restart, guard failures, concurrent decisions, uncertain sends and close cancellation.
- `router/contribute.test.ts`: supplied startup API triggers an immediate tick and subsequent timer ticks without a panel RPC; cleanup stops the timer. Existing service/HTTP tests cover persistent queue/correlation/reopen behavior, loopback raw-body/status handling, dedupe, model validation, watches, worker outcomes and explicit outbox confirmation.
- Existing notification protocol tests use loopback HTTP and isolated command receipt files, covering all eight presets, signatures, retries, timeouts, semantic errors, redaction, batching and cooldown.

## Audit And Remaining Integration

All four `MIGRATION.md` files cite actual local AgentDock implementation paths and distinguish implemented behavior from unsupported declarations and host-owned behavior.

Required root edits remain UNSATISFIED by this scoped task:

1. Register `contributeNotificationPresence(client)` once in `index.client.tsx`, not in a panel lifecycle.
2. Expose/reuse the already connected host `PaseoApi` and pass it to recovery/router startup, or invoke the documented ready-time typed RPC alternatives without waiting for a panel.
3. Mount the existing raw-body HTTP ingress bridge and existing companion task adapter where required.
4. Authoritative historical restart candidates, native Lark bot/handover/interactive recovery cards, and sidebar-session drag payloads require their documented host/channel contracts. Upstream implements these; they are not falsely classified as declarations or claimed as complete here.

No install, commit, shared daemon restart, real external notification/action/card send or production configuration change. DOM/service verification is not visual full-browser or live-provider/platform acceptance.
