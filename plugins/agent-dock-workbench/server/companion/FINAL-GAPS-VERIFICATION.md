# Final Companion Gaps

> Historical module-stage evidence. The wider production typechecks, Herdr timer typing and root ingress lint blockers listed below were subsequently resolved. The current integrated guide is [here](../../../../public-docs/plugins/agent-dock-workbench.md).

Verified in `/private/tmp/paseo-agent-dock-migration-20261212` on 2026-12-12.
No commit, installation, shared-daemon restart, or external message send.
Theme, composer, and root ingress were not edited for this task.

## Behavior

- Host archive admission reads the authoritative companion file on every check.
  Active main/companion protection covers direct, client RPC, snapshot and native
  descendant cascade paths before cancellation or mutation. Corrupt authority
  fails closed; released/retired state permits archive despite stale metadata.
- Contribution startup constructs one service using `server.paseo`, registers
  the Boards adapter, loads durable state and starts recovery immediately.
  RPCs, tools, Boards and timers wait for recovery. Native hooks wait only for
  state initialization because recovery itself can open native sessions.
  Timer work does not require a connected application client.
- Lark drafts persist optional `chat`, `replyTo`, `inThread` and `at` payloads.
  Confirmed sends use typed native IPC authenticated with the installed plugin
  identity. The host selects current channel bot authority, resolves chats and
  mentions via the native directory, validates reply chat, rechecks authority
  before send, and retains a stable delivery UUID. No `lark-cli` draft sender.
  Explicit thread flags are preserved; other existing SDK replies retain their
  default threaded behavior.

## Evidence

135 unique focused tests passed across the final-gap and regression runs:
25 startup/archive/native-draft/transport/daemon tests, 26 service tests, and
84 recovery/native-transfer/parent/adapter/outbox regressions.

The isolated daemon test uses real daemon, WS SDK, plugin IPC and filesystem;
only its model provider is fake. It vetoes a running main before cancellation,
checks unchanged storage, exercises authenticated draft IPC with no bot
configured, reloads the plugin, disconnects the client, observes durable watch
execution, and then verifies explicit release allows native archive.
The temporary daemon is closed by test teardown.

Passed: `npm run build:client`, `npm run build:plugin`, server typecheck,
companion test-inclusive typecheck, `tsconfig.companion-verification.json`,
targeted npm-script formatting and lint (zero warnings/errors), `git diff --check`.
No type or lint suppressions added.

Broader checks still have unrelated blockers, left unchanged:

- Builtin plugins: `herdr-provider/server/terminal-bridge.ts:78`, timer `unref`
  is not present on browser timer type `number`.
- SDK example typecheck: missing `@codemirror/lang-markdown` dependency.
- Whole `bootstrap.ts` lint: root-ingress async Express handler at line 1488,
  `oxc(no-async-endpoint-handlers)`. Native draft wiring has no lint diagnostic.

No real Lark send or full browser walkthrough is claimed.
