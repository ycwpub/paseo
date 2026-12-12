# Herdr Provider

Optional direct provider for an already-running Herdr Unix-socket engine. Uses
only the public Paseo provider SDK and typed plugin RPC registrations. The real
host manifest/compiler/evaluator is tested against Paseo 0.19.2. Enabling or
connecting never installs, updates or starts the Herdr engine. Managed operations
run only on explicit user invocation. This implementation was not installed.

## Reference Capability Comparison

Compared with `agent-dock/packages/herder-client/src`:

| Capability                                           | Adapter status                                                                                        |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Protocol-1 socket probe, deadlines and subscriptions | Implemented; real local Unix-socket simulator                                                         |
| Native CLI launch in an owned workspace              | Implemented; 24 CLI kinds, effective environment and text prompts                                     |
| Codex/Claude model and thinking flags                | Implemented; other CLI override formats rejected explicitly                                           |
| Live persisted-pane restore/list/replay              | Implemented; kind, workspace, cwd and Paseo ownership checks; bounded terminal replay                 |
| Interrupt and runtime exit/loss handling             | Implemented; does not delete persisted workspaces                                                     |
| Startup blocked prompts and explicit decisions       | Implemented for numbered/cursor menus and Y/N; never automatically approves                           |
| Stale-screen and action validation                   | Implemented; unsupported prompts require native terminal input                                        |
| Terminal socket fallback read/text/keys              | Implemented by typed `terminal` RPC, restricted to attached Paseo session IDs                         |
| CLI terminal NDJSON control/observe and resize       | Implemented; typed stream subscription, input/resize/detach RPC and bounded delivery                  |
| JSONL transcript/sidecar enrichment                  | Implemented; all 15 MIT upstream adapters, reasoning, tools, usage and negotiated metrics             |
| Sidecar discovery and replay                         | Implemented; native IDs, custom session directories, fresh-file exclusions and silent/replay restore  |
| Native transcript title updates                      | Negotiated `session.title`; durable host titles, notices on older hosts                               |
| Managed install/update/version repair                | Explicit checksummed operations; atomic plugin-owned replacement, external updates refused            |
| Pane-shell fallback and structured MCP/tools         | Owned pane launch/restore; exact Claude MCP preapprovals, unsupported policies rejected before launch |

## Managed Operations

The typed `managed.operation` RPC requires `{ operation: "install" | "update" |
"repair", confirm: true }`. The public provider SDK also exposes read-only
`installation.inspect`, explicit `checkForUpdates` and `update`. No install
button or client panel is contributed; callers must explicitly invoke the RPC.

Operations use `https://herdr.dev/latest.json` with target-specific assets and
SHA-256 checksums. Supported targets: macOS/Linux arm64 and x64, excluding Termux.
Raw, `.tar.gz`/`.tgz` and `.zip` assets are supported. Downloads require HTTPS,
reject redirects/embedded credentials, have deadlines and size limits; archive
extraction reads exactly one safe binary entry to stdout, never archive paths.
The staged executable must report the manifest version before atomic replacement
at `~/.paseo/plugins/herdr-provider/bin/herdr`. Failure or cancellation preserves
the previous binary; operations are serialized and staging is cleaned up.
Managed destination directories cannot be symlinks. Archive tools must be installed.

Read-only executable discovery prefers an explicit command/path, then PATH,
standard Unix paths, AgentDock's managed path, and this plugin's managed path.
It requires an executable file, not a directory. Updating a configured/discovered
external installation is refused. Repair explicitly replaces only the plugin's
managed destination; no Homebrew, AgentDock, PATH or shared engine is modified.
Install does not add PATH entries or restart an engine; select the returned path
explicitly when an external binary has higher discovery priority.

## Launch And Metadata

Native kinds fall back only when Herdr specifically rejects the kind, never on
arbitrary authorization/startup errors. TRAE CLI launches through owned pane-shell
methods directly. Shell arguments are quoted individually, without evaluation.
Blocked `agent_not_ready` native startup recovers the same agent with `agent.get`,
preserving its pending permissions. Clear missing-command/permission-denied shell
launch failures are rejected; pane exits and socket loss fail the session. No
completion is guessed from terminal text: unknown-status turns remain active until
interrupted. Restore validates pane/workspace/cwd/kind and Paseo ownership.

Structured MCP and tool policies are supported for Claude only: JSON MCP config,
`--strict-mcp-config`, and exact `mcp__server__tool` preapprovals. Wildcards,
ambiguous names, missing servers and unsupported `alwaysLoad` are rejected before
workspace creation. All other CLI kinds reject structured policies. No global
permission bypass flags are used. Decisions require matching action/behavior and
a freshly verified unchanged native screen; direct terminal controls remain explicit.

Native title and identity events require both connection and session negotiation.
The host persists initial/live titles and carries actual native IDs into usage
scopes without changing opaque persistence handles. Changed/cleared/exited IDs
invalidate usage-session keys; cached discoveries and asynchronous observations
cannot be attributed to the previous native session. See `SDK-REQUEST.md` for the
minimal shared contract and adapter changes.

`shared/terminal.ts` defines `terminal.stream` and the `terminal` RPC. Snapshot
operations are `read`, `text`, and `keys`; live attachment operations are `input`,
`resize`, and `detach`. Requests cannot select another socket, workspace or arbitrary native pane.
Text/key input is direct terminal input, not a structured assistant turn. No
client terminal panel is contributed. Permission responses must include the
displayed action ID and matching behavior. Unrecognized prompts are not guessed.

The bridge runs the already-configured Herdr CLI with `terminal session control`
or `observe`. Only control uses `--takeover`. NDJSON terminal frames are decoded
incrementally, including UTF-8 split across base64 frames and the final unterminated
JSON row. Missing CLI binaries fall back to ANSI socket snapshots; observe is
read-only and fallback resize fails explicitly. Eight attachments per session,
2 MiB output queues and bounded input prevent unbounded buffering. Abort, detach,
session close, runtime failure and plugin cleanup retire the owned attachment.

Sidecars cover Claude, Codex, Antigravity, Cursor, TRAE CLI, OMP, Pi, Grok, Kimi,
Qwen, Copilot, Droid, Qoder, Gemini and OpenCode. TRAE CLI uses owned pane-shell
launch and its native transcript reader. Reads are limited to 1 MiB per poll, rows
to 2 MiB. Rotation,
truncation, partial JSON and partial UTF-8 are handled without duplicate usage.
Native sidecars suppress duplicate terminal snapshots. Cache-write/reasoning/total
token counts are preserved through negotiated `session.metrics`.

## Verification

- Combined Herdr/Magpie, public provider/usage SDK, host provider adaptation and
  usage-registry regressions: 357 tests pass in 18 files. Four pre-existing host
  tests are skipped; no plugin tests are skipped. Herdr: 87; Magpie: 28.
- `terminal-bridge.test.ts`: real `/bin/sh` PTY via installed node-pty, actual
  WebSocket output/input and `stty size` confirms 37 rows x 101 columns. No native
  AI engine is used. Also verifies ANSI fallback, observe and split UTF-8 frames.
- `terminal-rpc.test.ts`: ordered typed delivery, ownership rejection, input,
  resize, detach, stalled-push cancellation, bounded queues, exit and host cleanup.
- `provider.test.ts`: 31 real Unix-socket tests, including native host Agent
  lifecycle, sidecar reasoning/tools/usage/metrics, replay versus silent restore,
  and session-close stream retirement, including close before spawn completes.
- `managed.test.ts`: 16 local HTTP/real executable tests for explicit operations,
  checksums, atomic repair/update, archive tools, symlinks, cancellation, concurrent
  calls, discovery and prerelease version comparisons. No production download.
- `launch.test.ts`: real shell quoting and exact structured MCP/tool policies.
- `metadata-host.test.ts`: actual plugin worker wire validation and durable Agent
  storage, initial/live titles, identity changes/clear, unchanged handles, two-level
  negotiation, unknown sessions and runtime failure. `usage-host.test.ts` checks
  stale listed accounts and identity changes during asynchronous discovery.
- `transcript-upstream.test.ts` and `transcript.test.ts`: 17 tests cover all 15
  upstream adapters plus partial records, UTF-8, rotation, oversized rows,
  custom CODEX_HOME and a transcript appearing after silent restore.
- `host.test.ts`: actual manifest validation, host compiler and bundle evaluation
  register the provider plus `terminal.stream` and `terminal`.
- `tsgo -p plugins/herdr-provider/tsconfig.json --noEmit`: production passes.
- `tsgo -p plugins/herdr-provider/tsconfig.transport-tests.json --noEmit`: isolated
  transport/sidecar tests pass, using the real public SDK without host lifecycle imports.
- `oxlint plugins/herdr-provider plugins/magpie-usage-source`: no warnings/errors;
  no lint or type suppressions added.
- Broader `tsconfig.tests.json` also checks the host lifecycle imports. It is
  blocked by existing host errors outside this plugin: `channels/async-storage.ts:87`
  (`ArrayBufferView` versus `writeFile` input) and `database/internal/daemon-database.ts`
  (`node:sqlite` type resolution). All owned test diagnostics are resolved; that
  run's only diagnostics are the host issues above. SDK build passes. Shared edits
  are confined to the necessary metadata contract, host adapter and usage cache.
- `oxfmt --check plugins/herdr-provider plugins/magpie-usage-source`: passes.

Local `herdr` and `magpie` binaries were not found on PATH, Homebrew, `.local/bin`,
`.cargo/bin`, or AgentDock's managed `.agentdock/bin` paths. Neither engine's
standard configuration directory exists. Actual native-engine execution remains
unverified; simulator tests are not evidence of an installed engine.

No actual engine installation, shared-daemon restart, commit, or root provider
registration/implementation edit. Existing unrelated worktree changes are preserved.
