# Native Router Migration

## Exports

- `server/router/index.ts`: `contributeRouter(server, startupPaseo?): () => void`, `getRouterService(paseo, server?)`, `createRouterHttpHandler(service)`, `registerRouterSourceDriver(service, sourceId, driver): () => void`, and driver types.
- `client/router.tsx`: `RouterPanel(props: PluginScreenProps)`.
- Typed RPCs: `router.get`, `router.mutate`, `router.ingress`, `router.dry-run`, `router.http-ingress`, `router.http-dry-run`; subscription `router.watch`.

## Native HTTP Bridge Contract

The root owns bootstrap routing. `createRouterHttpHandler` is an independently tested Node adapter, NOT a claim that the plugin mounted a second server or changed bootstrap.

Both HTTP RPCs take `{ sourceId, body, headers, github? }`, preserving the raw body before JSON parsing. `router.http-ingress` returns `{ ok: true, statusCode: 200 | 202, result: { accepted, duplicate, eventId, caseId?, decision? } }` or `{ ok: false, statusCode, error: { code, message } }`. The dry-run HTTP RPC has the same envelope and a 200 result `{ envelope, correlationKey?, decision }`.

The ordinary `router.ingress` RPC returns the result directly and throws errors; plugin serialization may discard the `IngressError.statusCode` property. Prefer the HTTP RPC envelope in the native bridge.

Status codes: 400 `INVALID_EVENT`; 401 `INVALID_SIGNATURE`, `INVALID_TIMESTAMP`, `STALE_EVENT`; 403 `REPO_NOT_ALLOWED`; 404 `SOURCE_NOT_FOUND`; 409 `SOURCE_DISABLED`; 413 `PAYLOAD_TOO_LARGE`; 503 `SOURCE_SECRET_MISSING`; unexpected failures are sanitized 500 `INTERNAL_ERROR`.

## Implemented

Durable source registry, secrets/secret references with public redaction, health/checkpoints, HMAC ingress/GitHub normalization/echo filters/repo and event allowlists, pre-dispatch persisted event dedupe, case correlation/open/waiting/closed/reopen, rule/model JSON decisions and safe fallback, real persistent Paseo router/worker Agents with stable create/send idempotency keys, pause/cooldown/durable retry, worker/permission notifications, terminal reply drafts, watches, inbox diagnostics, and explicit confirmed allowlisted comment outbox with marker dedupe, throttling, dead/uncertain states and policy-drift protection.

`workbenchDirectory(server)` scopes storage. Pass the SAME server to `getRouterService(paseo, server)` when connecting a host adapter; process environment is only the backwards-compatible fallback.

## Boundaries

- Upstream poll/stream/worker kinds are a registry/heartbeat surface, not concrete connectors. The migration adds real registration hooks with checkpointed poll emission, stream/worker lifetime, configuration restart, disable cancellation and cleanup. Connector implementations must be supplied by the host; no polling is invented for an arbitrary URL.
- Only GitHub `comment` has an upstream implemented external action. Other declared actions are rejected as `ACTION_DECLARED_NOT_IMPLEMENTED`.
- GitHub writes require an explicit per-payload user confirmation and a token. Uncertain writes are not retried automatically. Tests perform no external writes; marker detection/throttle tests use read-only mock responses.
- The default is safe dry-run/notification-only; model-selected foreign workspace/session/provider/model/effort targets are rejected rather than creating an unauthorized Agent.
- The current root supplies the ready startup API, starts queue processing without a panel RPC, and mounts the raw-body ingress bridge in the existing listener. No shared daemon restart, global installation or live external acceptance was performed.

## Verification

Focused checks and evidence: `../boards/VERIFICATION.md`.
Includes real loopback Node HTTP statuses/raw body/deduplication, real filesystem event persistence and restart, concurrent dedupe, cooldown/reopen, worker idle-race/terminal drafts, model JSON repair/target rejection, GitHub echo/repo checks, watch expiry, read-only outbox marker dedupe/throttling, poll checkpoint/stream cancellation/shutdown, and scoped synchronous subscription RPC handling.

## Upstream Audit And Root Request

The local upstream `apps/server/src/sources-router/service.ts:207-215` starts queue processing immediately, restores worker subscriptions and schedules ticks. `contributeRouter(server, startupPaseo)` now provides that startup entry; the root must pass the existing ready host API, as described in `../recovery/MIGRATION.md`. Restarted dispatching actions are kept uncertain rather than blindly retried, an intentional stronger side-effect guard than upstream action requeue.

Upstream `schema.ts` parses and repairs model decision JSON; `service.ts` implements sources, correlation, watches, inboxes, workers and actions. These paths are migrated and tested. The generic source driver registry is not evidence that a particular poll/stream connector is implemented upstream; real connectors still require root registration.

Mount the existing host's raw-body HTTP bridge and forward to `router.http-ingress` / `router.http-dry-run`, preserving body bytes and headers. Alternatively, in a Node host use `createRouterHttpHandler(getRouterService(paseo, server))` and continue normal routing when it returns false. Use the SAME daemon-scoped service; do not start another listener or another router runtime. `router.http-ingress` alone does not prove any public HTTP route is mounted.
