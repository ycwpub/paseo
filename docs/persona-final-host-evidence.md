# Final Persona Host Evidence

Date: 2026-12-12. Worktree: `/private/tmp/paseo-persona-parity-20261212`.

## Scope and Status

The three previously missing host bindings now exist in production bootstrap:

- `OriginalExperienceActions` produces trusted review cards from actual pending Assistant tool-permission events and scans pending requests on startup. SQLite records bind the card to the original conversation, request fingerprint and expiry. Caller-created cards cannot mint tool authority. Submission, review revision, current original request and live owner permissions are checked again before delivery. Approval delegates to the original AgentManager, not a parallel execution path.
- `EnrolledMeshReceiver` and `enrolledMeshContinuation` use `WebSocketServer.toolHosts()`, the existing connected-host directory, enrolled credentials, DaemonClient and authenticated logical routes. No URL, remote credential, permission or owner is accepted from a mesh payload. Typed reserve, prompt/control and history operations retain destination-node lease fences and group terms. Continuation sessions and effect identities survive SQLite reopen; uncertain effects are not replayed. Owner RPC exposes election, discovery and path setup without adding a credential system.
- `NativeSessionCalls` implements original in-app calls, not carrier telephone calls. Explicitly started calls invite all live, opted-in enrolled devices, queue ring and notification signals, choose the first answering device, withdraw companion notifications and request session voice for the original Assistant conversation. Native `voice.ready`, not invitation or URL opening, confirms pickup. Decline enters fallback without retry; timeout stops the old ring and retries under the existing rule limits; native notification acknowledgement confirms fallback delivery. Stop/withdraw commands remain queued until `signal.ack`. Failed or missing native receipts are unknown, never connected/sent.

The native enrollment, health and existing channel adapters remain in place. A source-lifetime correction in `session.ts` captures the requesting source's cancellation signal before leaving its request context. Runtime owner authorities are retained by source, and each mesh continuation rechecks its own source, not a different viewer session's scopes.

## Actual Evidence

- `action-host.e2e.test.ts`: an isolated production daemon, actual AgentManager and Assistant, real local WebSocket RPC, original queued tool permission, durable review/submission and original tool approval. The protected file does not exist before approval and is physically written afterward. A separate manage-only client without workspace authority cannot deliver the action, even while a fully authorized owner client is connected. Per-request action ports recheck the caller's live authority before and after authorization and before delivery. Repeated delivery retains one attempt. The deterministic provider fixture is used instead of an external model.
- `action-effects.test.ts`: physical database close/reopen, startup deduplication, subscription production, fabricated-card rejection, source drift, expiry and revoked authority. No extra approval is sent after drift/expiry.
- `mesh-host.e2e.test.ts`: two isolated production daemons, a real WebSocket proxy, password enrollment (wrong password fails), authenticated typed reserve/prompt/history, duplicate effects, disable/re-enable, physical connection loss/reconnect, continuation resume, primary-loss term advancement, stale revision/fence/term rejection, removed enrollment and rejected payload credentials/principals. Destination SQLite contains completed effect records.
- `mesh-host.test.ts`: physical database close/reopen preserves completed original effects; stale leases are checked before cached results are returned. Device role and supplied credentials cannot resume a host continuation.
- `call-host.e2e.test.ts`: isolated production bootstrap and real WebSocket enrollment, device role, original-conversation binding, ring receipt, answer, voice-ready callback and end. Generic owner pickup and fabricated native credentials fail. Original role and callback completion are physically present in SQLite.
- `call-host.test.ts`: first answer wins, wrong-device callback denial, exact callback identity, durable reopen/rebind, timeout cleanup, decline/fallback acknowledgement, stop signal consumption, source revocation, no automatic dispatch of unrelated queued calls and honest missing-receipt failures.
- Neighboring regressions cover execution-mesh, personal-media, personal-experience, device-tools, health/native bindings and original channels. Older urgent-call retry tests now provide explicit missed-call outcomes instead of redialing a still-ringing call merely because spacing elapsed.

## Verification Commands

Run from `packages/server`:

```sh
npx vitest run --config src/server/persona-parity/vitest.config.ts src/server/persona-parity src/server/execution-mesh src/server/personal-media src/server/personal-experience src/server/device-tools --testNamePattern='^(?!.*optional PAKE module)' --reporter=dot
```

Result: **52 files passed, 283 tests passed, 1 skipped**, exit 0. The skipped optional pinned PAKE test requires `go`; the unfiltered run reports `spawn go ENOENT`. No Go toolchain was installed. An initial root-directory run of the process-competition test used the wrong working directory; running from `packages/server` passes the actual competing-process SQLite test.

Run from worktree root:

```sh
npx tsc -p packages/protocol/tsconfig.json --incremental false
npx tsc --noEmit -p packages/server/src/server/persona-parity/tsconfig.json --pretty false
npx tsgo --noEmit -p packages/protocol/tsconfig.json --pretty false
npx tsgo --noEmit -p packages/server/tsconfig.server.json --pretty false
npx tsgo --noEmit -p packages/client/tsconfig.json --pretty false
npx oxlint packages/server/src/server/persona-parity packages/server/src/server/personal-media/urgent-calls.ts packages/server/src/server/personal-media/urgent-calls.test.ts packages/protocol/src/persona-rpc.ts packages/server/src/server/bootstrap.ts packages/server/src/server/session.ts
```

All passed. Shared server typecheck initially saw stale generated protocol declarations; rebuilding protocol output resolved the new missing-export errors. Lint: 0 errors, 0 warnings. Owned changed files were formatted with `oxfmt`.

## Native/UI Acceptance Boundary

Host integration tests send native callbacks through authenticated enrolled WebSocket clients; they do not establish real microphone audio or demonstrate OS ringing/notification presentation. The next app/native agent must consume `native-host/calls.signals`, invoke the original session voice participant flow, ring all capable devices, acknowledge stop/withdraw, and report `voice.ready` only after actual session voice readiness. `personal-media/calls.bind` identifies the immutable original target; `calls.state` is host intent/callback state, not independent proof of a device effect.

Existing `system.phone` URL opening is separate and cannot confirm these in-app calls. No PSTN or carrier connection is claimed. Device notifications, audio routing, background delivery and end-to-end user acceptance remain unverified. Continuation session storage is capacity-bounded (4096 sessions) and requires future retention policy for indefinite operation; current capacity exhaustion fails closed.

No commits, installation, shared-daemon restart, remote host changes or external messages were performed. Test daemons used isolated temporary homes and ephemeral localhost ports and were shut down.
