# Public Provider SDK Metadata Contract

Implemented under the explicit authorization for minimal shared SDK/host changes.
Plugin runtime code imports only public SDK contracts. The plugin also emits
reasoning/text/tools, usage and negotiated metrics through existing events.

Two additional negotiated capabilities:

- `session.title`: `{ type, sessionId, title }`, bounded nonempty title. The host
  stores metadata received during open and persists live updates through AgentManager.
  Older hosts receive a notice instead of an unrecognized mutation event.
- `session.native_identity`: `{ type, sessionId, nativeSessionId: string | null }`.
  The actual CLI ID is bounded and separate from the host UUID and persistence
  handle. Null clears it. Runtime failure/disconnection clears stale identity.
  Public session `UsageScope.nativeSessionId` is optional for compatibility.

Both the connection and session must select each event capability. Unoffered
events, unknown sessions and metadata arriving after terminal state are ignored;
sessions selecting unoffered capabilities are rejected. No persistence handle is
rewritten. Identity and model changes alter usage-session keys; the registry stamps
listed/observed accounts and rechecks identity after asynchronous discovery.

Shared changes: `packages/plugin/src/server/{provider,usage}.ts`, host
`agent/{plugin-provider,agent-sdk-types}.ts`, initial/live title handling in
`agent-manager.ts`, one optional title-forwarding line in `provider-registry.ts`,
and native usage scope/cache handling in `plugins/usage-sources/index.ts`.
There is no root provider implementation or registration change. Unrelated existing
edits in shared files are not part of this parity work.

Evidence: plugin-owned `metadata-host.test.ts` exercises the real plugin-worker
wire schema and AgentStorage persistence; negotiation/unknown-session/failure tests
exercise the host adapter. `usage-host.test.ts` verifies stale native account and
in-flight discovery isolation; existing host provider/usage suites also pass.

No real native engine or Magpie service was installed or run for this verification.
