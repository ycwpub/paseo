# Conversation Upgrades Implementation Plan

> For agentic workers: use subagent-driven-development and dispatching-parallel-agents for independent domains. Do not commit or push: the user authorized implementation, not publication.

**Goal:** Implement both diagnosed issues and all nine proposed improvements.

**Architecture:** Feature modules own behavior and tests. Existing extension files provide integration.
Current-turn identity is explicit and never derived from shared CLI defaults.

**Tech Stack:** TypeScript, Node.js, React Native/Web, Vitest, Lark SDK, local Office converter.

- [x] A — Lark context: `channels/lark/` history binding, relay provenance, generated Skill and CLI;
      regress receiving bot, same topic, bot replies, failure context and full/attachment reads.
- [x] B — Lark transport: feature modules for permission cards, CardKit, delivery receipts and safe
      SDK logger. Wire adapter and channel lifecycle; regress nonce isolation, expiration, retries,
      send/delete race, ordering, terminal update and fallback.
- [x] C — Preview: `app/src/file-pane/` PDF/Office viewer and HTML selection feedback; server file
      routes for bounded converter output. Regress supported formats, access and forged messages.
- [x] D — Agent visibility: current wait reason/duration and Profile fixed/remember-last defaults.
      Regress reason transitions and persisted/default selection.
- [x] E — Usage: feature-owned durable invocation ledger, attribution and atomic limits.
      Wire channel agent admission and expose deterministic inspection/control commands.
- [x] F — Authorization: failing tests for recommended scopes and verification_url, implement
      command/parser changes and correct UI error state; preserve existing authorization tests.
- [x] G — Integration: inspect every domain for spec compliance then quality, fix findings,
      update feature inventory and documentation. Run affected suites and upstream budget checker.
- [x] H — Runtime: build protocol/client/server/CLI and app, launch isolated daemon, inspect
      real local delivery/ledger/preview behavior and execute authorization startup with real CLI.
      Report external verification that still requires a user OAuth grant accurately.

Test commands: `npx vitest run <feature-test-path>` in the owning package;
`npm run typecheck:server`; `npm run typecheck --workspace=@getpaseo/app`;
`node scripts/check-upstream-file-budget.mjs`; `npm run build:server`;
`npm run build:daemon-web-ui`. Save unfiltered output before diagnosing failures.
