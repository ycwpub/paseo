# Process Management Implementation Plan

> **For agentic workers:** Use superpowers:subagent-driven-development to implement the backend task; the controller implements the independent client UI and integration verification. No commits, merges, installation or production restarts are authorized.

**Goal:** Add host process configuration, truthful runtime/port health, logs, start/stop/restart, macOS login startup, bounded recovery and a Ferry preset.

**Architecture:** Feature-owned server service, atomic store, runtime/launchd adapters and protocol leaf schemas. A native settings route and CLI share one correlated management RPC. Keep user services separate from internal managed-process reaping.

**Tech Stack:** TypeScript, Node child_process, Zod, React Native, Vitest, macOS launchd.

**Workspace:** `/Users/bytedance/.cache/paseo-process-management-20261215/worktree`, branch `feat/process-management-20261215`, baseline `c8a47347f`.

## Backend and contract

- [x] Add `packages/protocol/src/process-management.ts` with pure wire schemas and exported types: `ProcessConfig`, `ProcessSnapshot`, `ProcessEvent`, `ProcessManagementAction`, `ProcessManagementResult`. A single `process_management.manage.request` carries `requestId` and `action`; response payload has `requestId`, nullable `result`, nullable `error`. Actions: list, save(config), remove(id), start(id), stop(id), restart(id), logs(id,cursor?,limit?). Results: `processes`, optional `logs`, `events`, `cursor`, `capabilities`.
- [x] Config has optional id, name, command, cwd, port, optional healthUrl, autoStart, autoRestart, kind (`command`/`ferry`), optional stopCommand/statusCommand, startupTimeoutMs, stopTimeoutMs. Defaults normalized outside wire schemas. Snapshots contain config, status, pid, startedAt, checkedAt, portStatus, healthStatus, restartCount and error. Capabilities report supported platform self-start and Ferry recovery policy.
- [x] First write tests for invalid ports, duplicate start, occupied-port ownership, manual stop with restart enabled, exit recovery and durable reload. Run targeted files and observe the missing feature failure; then implement.
- [x] Add independent modules under `packages/server/src/server/process-management/`: store, service, process identity/port checks, generic runtime, launchd worker/platform adapter, Ferry adapter and session handler. Atomic private files under `$PASEO_HOME/services`; bounded redacted logs and event retention. Reuse existing identity inspection foundations.
- [x] Generic foreground command runs in owned process group. Stop validates identity, gives SIGTERM grace, and escalates only for still-owned processes. Use separate durable worker when needed so daemon/client shutdown does not own the service lifecycle. Single restart authority, persisted intention and rolling restart budget (5/10min), exponential backoff capped 60s, three failed health checks before recovery.
- [x] Ferry status parser extracts only safe fields; verify background PID plus port. Integrate its native autostart without a second conflicting supervisor. Unsupported custom recovery settings are capability-gated. Existing external instances require explicit takeover and cannot be killed by observation.
- [x] Register protocol request/response and an optional `processManagement` server feature. Session wiring delegates to the independent handler. Add `packages/client/src/process-management-client.ts` exposing `manageProcess(client, action)` so UI and CLI do not need broad client changes. Add CLI command registration through a thin import.
- [x] Run targeted tests, build protocol/client declarations locally, check backend type/lint and budget. Save full output under the cache parent.

## Native UI (controller)

- [x] Add `packages/app/src/process-management/` with plain form model, client state hook and screen. Write form tests first: create/edit isolation, correct port validation, Ferry defaults, changed fields preserved during background refresh.
- [x] Render Chinese name/command/cwd/port/health fields, independent autoStart/autoRestart controls, list with observed states and errors, start/stop/restart/edit/delete and logs/events; show host capability failure and never fake success.
- [x] Add host settings route `/settings/hosts/[serverId]/processes` and one native host-settings entry. Read routing/design/form conventions before editing.
- [x] Add browser component verification for creation, editing, operation feedback, log display and narrow layout. No live shared process mutations in UI tests. Final evidence: 8 form-model tests and 6 Chromium panel tests; Ferry policy capability gates and invalid host timestamps included.

## Verification and review

- [x] Real disposable HTTP process: check PID and port, logs, stop, crash recovery, health recovery and controller/worker reload; remove all test launchd jobs.
- [x] Ferry: read shared 8790 state only; determine if separate FERRY_HOME and port safely isolate start/stop. If safe, complete real separate instance controls and recovery; otherwise report that limitation clearly.
- [x] Review spec compliance, then code quality, repair findings and rerun only affected checks.
- [x] Run required typecheck, lint, formatting and fixed upstream file budget; record actual outcomes and limitations in a user-facing verification file under `/Users/bytedance/paseo`.
- [x] Leave the completed worktree uncommitted, unmerged and uninstalled. Report exact branch/path, verification evidence and remaining rollout actions.

Final evidence: 78 focused tests passed (backend 57, protocol 2, client 1, CLI 1, app 17); package/app typechecks, affected builds, lint/format, diff hygiene and unchanged budget 492 passed. Native Ferry isolated controls and launchd load/unload verified. Actual login/reboot and Linux were not tested. Ferry automatic recovery is unsupported; live log transport spool grows until stop. Worktree remains uncommitted, unmerged and uninstalled.
