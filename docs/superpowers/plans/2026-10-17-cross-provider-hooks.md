# Cross-Provider Hooks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a Host Hooks page whose lifecycle commands execute consistently for Paseo-managed Codex, Claude and Trae sessions.

**Architecture:** Persist one protocol-owned global Hook list in daemon config. Build a launch-scoped runner/context that Claude invokes directly and Codex/Trae invoke through the existing `paseo hooks` CLI bridge. Provider adapters merge rather than replace existing Project audit, subagent observation and terminal activity hooks.

**Tech Stack:** TypeScript, Zod, Node child processes, Claude Agent SDK hooks, Codex/Trae command hooks, React Native/Expo, Vitest.

**Spec:** `docs/superpowers/specs/2026-10-17-cross-provider-hooks-design.md`

## Global Constraints

- Support exactly the ten requested event names.
- Disabled configuration is a no-op.
- Hook commands execute sequentially with bounded stdin/stdout/stderr and timeout.
- Only `UserPromptSubmit`, `PreToolUse` and `PermissionRequest` may block.
- Preserve existing terminal activity, Project tool-audit and subagent observation hooks.
- New config and capability fields are optional and backward-compatible.
- Use Simplified Chinese by default and update `docs/extension-development-standard.md`.
- Run focused tests only, plus full lint/typecheck/format and build checks.

---

### Task 1: Protocol and persisted configuration

- [ ] Add failing schema/config round-trip tests.
- [ ] Define event/config schemas and add optional `agentHooks` to mutable daemon config and patch.
- [ ] Persist and resolve defaults through config/store/bootstrap/App normalization.
- [ ] Run focused tests.

### Task 2: Unified Hook runner and CLI bridge

- [ ] Add failing tests for ordering, stdin, environment, timeout, continue/block semantics and context validation.
- [ ] Implement launch-context serialization and bounded command execution.
- [ ] Extend `paseo hooks` with the internal `ConfiguredAgentHook <event>` callback.
- [ ] Run Server and CLI tests.

### Task 3: Claude, Codex and Trae integration

- [ ] Add failing provider tests for all ten event registrations and preservation of existing hooks.
- [ ] Add configured hooks to `AgentLaunchContext`.
- [ ] Merge callbacks into Claude SDK hooks.
- [ ] Merge command hooks into Codex thread config.
- [ ] Inject equivalent command hooks into Trae launch args.
- [ ] Run focused Provider tests.

### Task 4: Host Hooks page

- [ ] Add failing form-model and route regression tests.
- [ ] Implement draft conversion, validation and row editing.
- [ ] Add the Host sidebar route and `configuredAgentHooks` capability gate.
- [ ] Save through the existing daemon config RPC with visible pending/success/error states.
- [ ] Run focused App tests.

### Task 5: Verification and commit

- [ ] Update the branch feature inventory.
- [ ] Run all focused tests.
- [ ] Run lint, typecheck, format, Server build, budget, overlay and diff checks.
- [ ] Commit all changes.
