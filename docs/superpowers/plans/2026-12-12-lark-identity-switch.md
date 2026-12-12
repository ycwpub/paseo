# Lark Task Identity Switching Implementation Plan

> For agentic workers: execute with subagent-driven-development; implement and review each dependency before advancing. No commits, merges, installs, external sends, or shared daemon restarts are authorized.

**Goal:** Give substitutes and group processors one complete workflow with independently selectable read/reply bot or personal identities, retaining business configuration and isolating in-flight tasks.

**Architecture:** Extend the established substitute/group configurations and task stores with optional identity selectors, per-identity directory bindings, and immutable task identity/delivery snapshots. Adapt personal protocol reads and sends into the existing channel service; do not introduce another Agent, rule, scan, or Bash engine. Preserve bot transport features and expose explicit personal-card capability limits.

**Tech Stack:** TypeScript, Zod, React Native/Expo, Vitest, personal Feishu HTTP/WebSocket protocol, native AgentManager.

## Task 1 — Wire contract

- [x] Add failing protocol tests in `packages/protocol/src/channel/lark/task-identity.test.ts` for independent identities, namespace-safe saved bindings, optional snapshots, and legacy messages.
- [x] Add `task-identity.ts` defining `LarkTaskIdentitySchema` as `{type:bot,botId}` or `{type:user,accountId}`, optional configuration selectors, identity-scoped audience/message trees and listen chats, explicit source/destination reply mappings, optional prefix/reply/review settings, and optional frozen task identity/delivery metadata.
- [x] Extend `substitute-types.ts`, `substitute-task-types.ts`, `group-processor-types.ts`; allow an empty legacy `botId` when explicit personal identity is supplied, validated at service boundaries. Add optional `server_info.features.larkTaskIdentities`.
- [x] Run `npx vitest run src/channel/lark/task-identity.test.ts --bail=1` in protocol; build protocol; review compatibility.

## Task 2 — Server identity adapter and shared processing

- [x] Write failing focused server tests covering user/user, user/bot and bot/user reply mappings, source topic preservation, self/echo exclusion, rules, configured scan windows and contexts, AI/Bash dispatch, unknown-send recovery, account logout and task identity snapshots after switching.
- [x] Extend personal runtime with a checked client accessor and external message observer; integrated modes enter existing shared substitute/group admission. Preserve existing personal task runtime for legacy tasks.
- [x] Add a bounded personal read/send adapter that normalizes enriched events, preserves raw/mention/topic data, reads personal directories and configured history windows, and resolves explicit cross-identity destinations. Never interpret numeric IDs as bot IDs or silently change send identity.
- [x] Extend `lark-channel-service.ts` create/update/enable, reads, scan scheduling, matching, dispatch, retries and completion through the adapter. Use existing rule/context/prompt/Bash/Agent engines and task stores. Personal tasks run foreground, preserve Project retention, and reply in their original topic.
- [x] Persist effective identity and configuration before dispatch and durable delivery intent before sending; old tasks keep their captured identity on identity-only edits, while disabled/deleted configurations and logged-out accounts block sends. Unknown sends cannot be automatically retried.
- [x] Migrate existing personal modes once into the shared configurations, preserving all supported settings and history, disabling their old scanner to prevent duplicates. Advertise capability only once server integration works.
- [x] Add review/send/discard task actions if selected; preserve bot streaming/evaluation/permission/voice behavior. Reject unsupported personal CardKit selections with a clear capability error, retaining the configuration draft.
- [x] Run only changed server test files; build server dependencies before type checking.

## Task 3 — Unified editing and task display

- [x] Add failing app form and browser tests for read/reply selectors, pure user configuration without a bot, switching saved configurations, preserved business fields and separate ID bindings, legacy hosts, review actions, task identity badges and capability feedback.
- [x] Replace the new-host substitute editor's two-form switch with the established full substitute form. Add a shared identity field component to substitute and group editors; use personal account list and chat directory when reading as user. Default identities together, permit independent selection, and save inactive authority's bindings separately.
- [x] Preserve targets, rules, schedules, prompt variables, Bash scripts, retention and evaluation drafts on switching. Make prefix optional. Require explicit source/destination mappings when read and reply identities differ.
- [x] Keep legacy-host bot editing usable; gate identity changes once at the host capability boundary. Keep old personal task history accessible without duplicate configuration entries.
- [x] Show captured read/reply identity and delivery state in existing task lists; add review send/discard controls and block unknown resend.
- [x] Run changed form tests and focused Chromium browser tests.

## Task 4 — Integration and review

- [x] Review requirements against implementation, then code correctness; fix issues and rerun affected tests.
- [x] Verify real isolated HTTP/WebSocket/native Agent execution and JSON/SQLite persistence without real Feishu sends or shared daemon changes.
- [x] Run builds, full workspace typecheck, whole lint and changed-file lint; record existing unrelated failures separately.
- [x] Update product docs and save the final Chinese verification report under `/Users/bytedance/paseo/lark-identity-switch-verification-20261212.md` with scope, commands/results, capability limits and exact worktree/branch.
