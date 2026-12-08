# Sandbox Runtime Proxy Implementation Plan

> **For agentic workers:** Use the verification-before-completion workflow. The user has approved implementation; execute the following steps in the isolated worktree.

**Goal:** Reuse sandbox-runtime's cross-platform TLS and request-target components for Project HTTPS control.

**Architecture:** A single adapter owns all sandbox-runtime imports. The authenticated CONNECT handler binds Project identity in a closure; existing authorization, pinned upstream transport, persisted CA, bounded asynchronous leaf signing, weak/strong control and audit remain authoritative. Reuse `serverTlsOn`, `boundTunnel`, `readRequestTarget` and `hostHeaderValues` rather than the process-global SandboxManager or the complete proxy, whose hooks cannot preserve Paseo's handshake-failure and credential contracts.

**Tech Stack:** Node, TypeScript, sandbox-runtime 0.0.83 (exact dependency; Node >=22.12), Vitest.

## Scope and compatibility

The adapter uses deep imports because the package root does not export these components. Keep the version pinned and verify these imports in the build and real TLS tests before upgrades. No new OS sandbox, daemon configuration or system-wide trust changes.

Path enforcement refuses ambiguous leading slashes as well as dot segments and backslashes. Paseo retains its stricter rejection of malformed escapes, fragments, encoded separators and semicolons. Signed queries, empty queries and percent-encoded data retain their spelling.

## Tasks

- [x] Add failing enforced-leading-slash regressions in `project-proxy-request-target.test.ts`; run that file with `--maxWorkers=1`.
- [x] Add `project-sandbox-runtime-adapter.ts` and its matching test file. Verify TLS across a real socket, CONNECT head bytes, error/timeout cleanup, and request-target spelling.
- [x] Pin the dependency in `packages/server/package.json`, `packages/cli/package.json` and `package-lock.json`; keep shared checkout dependencies untouched.
- [x] Wire the adapter into `project-proxy-request-target.ts` and `project-egress-proxy-server.ts`. Delete the replaced local TLS server and raw Host extraction loop.
- [x] Verify existing wire, MITM, streaming, weak/strong, Project revocation and origin-only audit regressions.
- [x] Build the server; run targeted lint, format and repository file-budget checks. Update the owning product document and feature inventory.
- [x] Run a standalone HTTP/TLS fixture from built output on macOS and the configured Linux host, with physical origin hits and audit files. Use isolated temporary homes/ports.

## Verification commands

`npm run test:unit --workspace=@getpaseo/server -- src/server/project-call-permissions/project-proxy-request-target.test.ts src/server/project-call-permissions/project-sandbox-runtime-adapter.test.ts src/server/project-call-permissions/project-egress-proxy-server.url-parsing.test.ts src/server/project-call-permissions/project-mitm-proxy.test.ts src/server/project-call-permissions/project-proxy-http-transport.test.ts --maxWorkers=1`

`npm run build:server`

`npm run typecheck --workspace=@getpaseo/server`

`npm run lint -- <changed TypeScript files>`

`node scripts/check-source-overlays.mjs && node scripts/check-upstream-file-budget.mjs`

No commit, push, merge or shared daemon restart is included.

## Approved URL matching follow-up

- [x] Add failing host/editor and deny path regressions.
- [x] Share a browser-safe exact-host canonicalizer between editor and permission engine.
      Retain pattern spelling, IP family and TLS identity; accept case, DNS root dot, IDNA and IPv6 compression.
- [x] Add IPv4/mapped IPv6 candidates only for deny host matching.
- [x] Match deny paths against raw and one unreserved ASCII decoding view; keep allow and forwarding bytes.
- [x] Update owner documentation/inventory; run targeted tests, build, typecheck and budget checks.
- [x] Verify compiled proxy output on macOS/Linux with real origin requests/audit files; obtain independent review.

Independent review found wildcard-producing host normalization (`*.` / fullwidth star) and
non-idempotent repeated DNS root dots. Both were reproduced with failing tests; the helper now
rejects these inputs after IDNA conversion, and proxy authority parsing reuses the same helper.
Final targeted regression count: protocol 64, editor 35, server 50. All passed; protocol/server/app
types, server/CLI build, changed-file lint/format and the enforced 264-file non-growth budget passed.

Final compiled module SHA-256: `0d04cd70e8a6c1381cd8f702ebea0d22ce0378a684fcb3e4ea0b74a7c4dbe5ea`.
macOS Node 24.18 and Linux Node 22.16 each passed 38 real HTTP/TLS scenarios with matching statuses
and origin hit counts. Evidence and logs: `/Users/bytedance/paseo/url-matching-validation-20261201`.
Independent follow-up review passed 57 focused tests and an expanded host/save/dialog/parser matrix;
no remaining P1/P2 or new demonstrable issue in the two review fixes.
