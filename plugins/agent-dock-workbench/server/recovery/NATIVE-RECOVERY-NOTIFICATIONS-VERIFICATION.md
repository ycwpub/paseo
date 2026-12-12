# Native Recovery And Notifications Verification

Date: 2026-12-12. Worktree: `/private/tmp/paseo-agent-dock-migration-20261212`.

## Delivered

- Typed SDK native bridge and authenticated plugin IPC for recovery candidates, live guards, recovery-card synchronization and native Lark notifications. Credentials remain host-only. Host requests during contribution use the authenticated child without changing startup sequencing.
- Authoritative native recovery capture before restart repair: stored running intent, latest accepted SQLite user prompt, turn/time, user-stop/outcome and native ownership. Durable restart window; conservative live guards; one-time native ownership migration reconciliation.
- Workbench startup merges native candidates and plugin-ledger observations. Missing hook prompt/time is filled from native history without reopening canceled turns. Original request/root/attempt are separate from the accepted continuation prompt, preserving repeated-attempt checks and prompt supersession safety.
- Official native Lark bot delivery with selected handover bindings, explicit/user/application-owner fallback, source-chat suppression, badges and validated operator mentions. The generic webhook path remains independent. Native Lark defaults disabled.
- Interactive recovery cards invoke `recovery.decide`. Current bot/application/credentials, chat/message, nonce, operator and current binding are validated before invocation. Durable one-time callback claims and panel decisions share engine idempotency. Terminal states cannot regress from stale snapshots; content hashes deduplicate updates; explicit rejection allows fallback, unknown acknowledgements do not trigger replay.
- Bootstrap dependency wiring captures history before native repair, reconciles ownership after workspace bootstrap, binds the native host and decorates the existing official event adapter. No additional listener, ingress edit or plugin startup-order change.

## Evidence

Focused regression command:

```sh
npx vitest run --reporter=dot --config packages/server/vitest.config.ts packages/server/src/server/channels/lark/agent-dock/native-recovery.test.ts packages/server/src/server/channels/lark/agent-dock/native-recovery.e2e.test.ts packages/server/src/server/channels/lark/agent-dock/native-notifications.test.ts packages/server/src/server/channels/lark/agent-dock/native-lark-client.test.ts packages/server/src/server/channels/lark/agent-dock/native-workbench.test.ts plugins/agent-dock-workbench/server/recovery plugins/agent-dock-workbench/server/notifications
```

Result: **84 tests passed across 11 files**.

The end-to-end test seeds real native AgentStorage files and accepted SQLite timeline rows before starting an isolated daemon with the actual bundled workbench. It verifies startup candidates without prior plugin hooks, original and later user stops, real plugin RPC/IPC continuation dispatch, an authenticated Lark card callback raced with a panel decision and duplicate callback, exactly one fake-provider turn, physical resumed-state persistence, card update and plugin reload without replay. Provider execution and external Lark writes are mocked; native daemon/storage/SQLite/RPC are real.

Native unit tests cover ownership/source classification, latest accepted versus rejected messages, current workspace/stop/outcome checks, official bot API request shape and application-owner lookup. Card tests cover forged/revoked authority, credential rotation, unbinding, concurrent decisions, stale snapshots, failed patches, definite rejection versus unknown acknowledgement, fallback, source suppression and badge/mention rendering. Workbench tests cover repeated recovery attempts, prompt-read gaps, cancellation, timers/cleanup and notification away-gating/presence.

Broader regression run additionally included `plugin-process.test.ts`, `runtime.posix.test.ts`, `native-registry.test.ts`, builtin workbench tests/end-to-end tests and native `restart-recovery/index.test.ts`: **183 passed, 2 failed across 17 files (185 tests total)**. Both failures are in the unrelated generic builtin workbench end-to-end fixture at lines 159 and 381: it passes `config.provider: "claude"`, but the current client requires `provider/model`. The 16 other files passed; no recovery/notification test failed. That fixture was not edited.

## Static Checks

Passed:

```sh
npm run build:plugin
npx tsc -p packages/server/src/server/channels/lark/agent-dock/tsconfig.native-verification.json
npx tsc -p plugins/agent-dock-workbench/server/recovery/tsconfig.verification.json
npm run typecheck --workspace=@getpaseo/server
git diff --check
```

Owned native adapters, typed bridge, worker/runtime and workbench recovery/notification lint: **0 warnings, 0 errors on 28 files**. Scoped configurations include owned tests and their transitive dependencies; they do not add type or lint suppressions.

Out-of-scope checks remain non-green: full builtin-plugin typecheck reports `plugins/herdr-provider/server/terminal-bridge.ts:78` (`unref` on `number`); bootstrap lint reports the existing/concurrent ingress async Express handler at `packages/server/src/server/bootstrap.ts:1487`. Neither was changed or suppressed.

## Execution Boundaries

All test daemons and fixtures are isolated and closed. No shared daemon restart, commit, installation, real provider request or external platform write. Root already exposes the ready API and registers presence; those startup/ingress contributions were preserved.
