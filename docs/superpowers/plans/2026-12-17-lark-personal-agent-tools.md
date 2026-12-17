# Lark Personal Agent Tools Implementation Plan

> Execute in the approved isolated worktree with test-driven-development and subagent-driven-development. No commits, production daemon restart or live message sends are authorized.

**Goal:** Expose existing personal Lark web sessions to ordinary and external Agents through native tools, stdio MCP and CLI.

**Architecture:** Owned `channels/lark/personal-tools/` modules define schemas, a durable receipt ledger, runtime adapter and authenticated loopback entrypoint. Existing channel/bootstrap/catalog files only wire dependencies and lifecycle.

**Tech Stack:** TypeScript, Zod, Node HTTP/crypto, Vitest, existing LarkUserRuntime and Paseo tool catalog.

## Tasks

- [x] Entrypoint: create `personal-tools/entrypoint.ts` and tests. Constructor takes home and host with `authenticate(agentId, credential): Promise<string>` and `call(caller, method, params): Promise<unknown>`. Generate self-contained client.mjs and endpoint.json under home/channels/lark-personal-tools. Method `list` returns MCP tool manifest. Authentication accepts either native Agent credential or independently rotatable external credential. Preserve a stable external owner across credential rotation; legacy token-only records use their original hash as owner. No secrets in results. Implement local CLI `--rotate-token` and stdio MCP. Test real HTTP and spawned CLI/MCP, bad auth/origin/method, rotation and shutdown. Run with `node node_modules/vitest/vitest.mjs run packages/server/src/server/channels/lark/personal-tools/entrypoint.test.ts`.
- [x] Service: create `personal-tools/schemas.ts`, `service.ts`, `runtime.ts` and tests. Six tools accounts/chats/contacts/send/reply/receipt, strict input validation, numeric personal identifiers, required accountVersion for writes. Reuse runtime connection and directory queries; verify targets and source-message ownership before delivery. Persist sending before protocol send; deduplicate by caller/account/version/requestId, reject changed payloads, share in-flight results, mark ambiguous sends and interrupted receipts unknown. Test with isolated files and fake protocol client, never live sends.
- [x] Integration: reuse the channel's existing public userIdentity. Bootstrap starts/closes independent entrypoint, authenticates native Agent identity using existing registry. Register tools for enabled native/top-level catalogs with existing policy and permission checks, ensuring ordinary Agents do not need a Lark invocation. Add catalog and adapter tests.
- [x] Verification and docs: 230 focused/regression tests passed. Server types, repository lint/format and diff checks passed. Full workspace types were run and remain blocked by dependency/type mismatches in unrelated packages. Added `docs/product-extensions/lark-personal-agent-tools.md` with CLI/MCP instructions, token rotation, request examples, receipt semantics and existing-chat scope. Updated extension development standard and created workspace verification deliverable.

## Review checks

Spec: six tools accessible in ordinary and external Agents; account/version explicit; text/mentions/topic supported; receipt survives restart and cannot resend unknown. Quality: no credential disclosure, no new protocol session, no shared-source implementation overlay, no edits to production config, explicit bounded inputs and lifecycle ownership.
