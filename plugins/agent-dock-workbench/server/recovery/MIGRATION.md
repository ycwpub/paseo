# Native Recovery Migration

## Implemented

`contributeRecovery(server, startupPaseo?): () => void` registers typed config/get/audit/decision RPCs, synchronous subscriptions, lifecycle hooks and cleanup. Root supplies its ready `server.paseo` and typed `server.native` bridge. Startup audits run without a panel mount or another hook. `RecoveryEngine` persists observed open turns and recovery chains, rehydrates staggered timers, supports auto/confirm/off, and checks ownership, age, attempts, permissions, queue and current native history before a queued continuation. Accepted sends are not labeled completed; uncertain sends are not retried blindly. Closing cancels timers and drains tracked work.

`NativeWorkbenchRecovery` captures native storage and accepted SQLite prompts before restart repair changes running flags. It preserves user-stop/outcome evidence, classifies native/internal/source ownership, and reconciles only ownership stamped by the one-time legacy startup migration. Native history fills incomplete hook data. Recovery chains store the original request separately from the accepted continuation prompt, so repeated attempts retain their root without weakening latest-prompt checks.

`NativeWorkbenchLark` sends official bot-authenticated interactive recovery cards using native handover/fallback targets. Callbacks are decorated onto the existing official adapter, not a second listener. Current bot/application/credential, message/chat, nonce, operator and binding authority are required. The callback invokes the same `recovery.decide` RPC as the panel. Durable receipts, one-time decision claims, monotone terminal state and content hashes prevent duplicate sends, stale buttons and duplicate updates; unknown delivery acknowledgements never trigger blind replay.

## Upstream Audit

Reference: `/Users/bytedance/paseo/agent-dock` (local read-only snapshot).

| Actual upstream implementation                                                                                | Native migration                                                                           |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `apps/server/src/service.ts:359-367` invokes `taskRecovery.start()` after host readiness                      | Root passes the existing ready API; native requests are authenticated during contribution  |
| `apps/server/src/task-recovery/service.ts:227-233` startup audit                                              | Immediate native/history and plugin-ledger audit, with lazy fallback on older hosts        |
| `service.ts` auto/confirm/off, chain attempt cap, stale/internal/user-stop guards, stagger and queue dispatch | Native status, accepted prompt, ownership, outcome, permissions, queue and timeline checks |
| `service.ts:255-311` daemon-restart candidate snapshots and historical SQLite fallback                        | Pre-repair capture from native storage and SQLite, persisted across restarts               |
| `service.ts:559-777` Lark confirmation delivery, card update and cross-channel decisions                      | Official native cards and authenticated callbacks to the panel's idempotent decision RPC   |

## Host Wiring

Bootstrap captures native recovery before `restartRecovery.prepareStartup`, reconciles ownership after native workspace bootstrap, binds `createNativeWorkbenchHost` to the plugin runtime, and decorates the official Lark adapter. Legacy automatic restart dispatch is disabled only while the actual enabled workbench owns it. No ingress or plugin startup ordering changes are needed. Credentials remain in the host; the plugin receives only typed candidate/guard/card operations. Native Lark delivery defaults off until configured.

## Verification

See `NATIVE-RECOVERY-NOTIFICATIONS-VERIFICATION.md`. Tests include native storage and SQLite seeded before an isolated daemon start, real plugin IPC/RPC and continuation dispatch with a fake provider, authenticated cards raced with panel decisions, physical receipt persistence, plugin reload, ownership/status/queue/prompt/user-stop guards and repeated-attempt recovery. External Lark writes are mocked. No shared daemon restart, commit or installation was performed.
