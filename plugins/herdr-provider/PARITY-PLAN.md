# Available Parity Implementation Plan

## Final Upstream Pass

Explicitly authorized implementation; no real installation, commit or daemon restart.
Scope: this plugin plus the minimum public SDK/host metadata contract.

- [x] Test and implement explicit managed inspect/check/install/update/repair with
      real HTTP and executable fixtures, bounded downloads and atomic replacement.
- [x] Test and implement owned pane-shell launch, restore, prompt and permission
      handling; exact Claude MCP/tool policies; fail unsupported requests early.
- [x] Negotiate native identity/title events, persist titles through the host and
      propagate native IDs into isolated usage scopes without changing persistence.
- [x] Verify command/socket/host tests, types, lint and formatting; document gaps.

Goal: finish AgentDock's implemented terminal and transcript capabilities using
public plugin contracts, without installing engines. Only the explicitly allowed
shared native metadata contract/adapter and usage-cache changes are included.

Architecture: typed terminal RPC plus subscription, an owned CLI stream bridge
with socket fallback, and AgentDock's MIT-licensed 15-adapter transcript reader
mapped into native provider events. Magpie can receive the actual negotiated native
identity through public usage scopes, separate from host/persistence identifiers.

- [x] Add failing stream, sidecar and real HTTP route tests.
- [x] Implement terminal control/observe NDJSON, resize, lifecycle and fallback.
- [x] Port all 15 supported sidecars, add bounded reads, and integrate discovery,
      restore/replay, reasoning, tools and usage without duplicate PTY output.
- [x] Implement session-bound Magpie routing, provider/model selection and 429
      diagnostics; keep credentials origin-bound and reject redirects.
- [x] Run both plugin suites, real PTY WebSocket tests, production/test types,
      lint and formatting with no suppressions; update overviews with evidence.

Result: 357 combined plugin/SDK/host tests pass (four pre-existing host skips);
production and isolated transport-test typechecks pass; SDK builds, lint and
targeted formatting checks pass without suppression.
The full Herdr host-inclusive test typecheck reports only existing host errors
in async-storage and node:sqlite resolution. Automatic native title persistence
and native identity propagation are implemented with two-level negotiation.

Real Herdr/Magpie engines remain unverified. Managed operations use only local
HTTP/executable/archive fixtures during tests. CLI permission bypasses from the
reference are deliberately not copied; unsupported structured policies fail early.

Tests live in each owned `server/` directory. No commits, native engine installs,
root provider registration edits, or shared daemon restarts are part of this plan.
