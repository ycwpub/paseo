# Doubao Image Input Implementation Plan

> Execute inline in this isolated worktree. The user authorized the previously proposed Read-based image bridge and requested independent worktree implementation. No commit, merge, installation, shared daemon restart, or agent delegation is requested.

**Goal:** Accept Paseo image prompt blocks in the Doubao provider and recognize them through the native Read tool.

**Architecture:** Keep the existing `-p - --output-format stream-json --permission-mode ask_risky` transport. Materialize image blocks into a private, per-turn temporary directory and add numbered Read instructions only to the native prompt. Retain files through native process completion, including the existing startup retry, then remove them before publishing the turn terminal event. Preserve original user text and all current audit, approval, interruption, and resume behavior.

**Tech Stack:** Node.js filesystem APIs, existing `AgentPromptInput` and raster MIME sniffing, TypeScript, Vitest, installed Doubao CLI 2.37.2.

## Design decisions

- The native CLI has no `--image` or structured image input parameter. Its TUI has an internal attachment interface, but connecting to it would require a separate transport. The verified Read bridge fits this focused change.
- Support PNG, JPEG, GIF, and WebP image blocks. Check base64, MIME/content consistency, and bounded image count/total bytes using existing shared limits before writing files. Do not accept user-provided arbitrary file paths as image payloads.
- Create directories with owner-only access and write numbered files with mode `0600` and exclusive creation. Use generated paths and JSON quoting in instructions.
- Reserve turn ownership before asynchronous file work. Honor immediate interruption and cleanup after success, failure, cancellation, and startup recovery. Reject unsupported non-image attachments explicitly.
- This bridge produces native Read tool calls. It does not provide tool-free direct vision input or configure Doubao to use a custom Ark endpoint.

## Task 1: Prove and implement image prompt transport

**Files:** `packages/server/src/server/agent/providers/doubao/agent.test.ts`, `agent.ts`, and a focused `prompt.ts` in the same directory if resource management warrants extraction.

- [x] Add a regression using the existing fake CLI and real filesystem. Submit original text plus a valid PNG image block. The fake process must read the staged file, record its contents and mode, and show the original user echo excludes transport instructions.
- [x] Run `npx --no-install vitest run src/server/agent/providers/doubao/agent.test.ts --maxWorkers=1 --bail=1` from `packages/server`; observe rejection by the current text-only adapter.
- [x] Implement text/image splitting, validation, private staging, numbered Read instructions, and cleanup within the existing turn lifetime.
- [x] Run the same regression command and verify image bytes, file privacy, cleanup, original echo, and text-only behavior.

## Task 2: Exercise resource and error boundaries

**Files:** The same provider tests and resource module.

- [x] Add behavioral coverage for multiple images and image-only prompts, malformed/unsupported/oversized input, failed native turns, immediate and in-flight interruption, and startup retry retaining identical files.
- [x] Test each new behavior before adding any implementation needed for it. Use real files and the existing fake CLI; do not mock filesystem functions.
- [x] Verify there are no staged files after each settled turn and a fresh turn can start after cancellation or invalid input.
- [x] Run the three focused provider regression files with `--maxWorkers=1 --bail=1`; the clean baseline is 25 tests.

## Task 3: Native image recognition and documentation

**Files:** `docs/doubao-provider.md` and focused real-provider verification; user-facing evidence under `/Users/bytedance/paseo`.

- [x] Run the worktree's actual DoubaoAgentClient with a nonrevealing image prompt and native DeepSeek model ID `15760165378`. Verify correct colors/shapes/count and a completed native Read call.
- [x] Inspect staged files while the invocation is active and confirm removal before the terminal event. Keep native session IDs and result evidence.
- [x] Update provider documentation to distinguish Read-based image input, TUI attachments, unsupported direct image flags, and unchanged audit/approval limitations.
- [x] Format only changed files with `npm run format:files -- <paths>`, then run `npm run lint -- <changed TypeScript paths>` and `npm run typecheck --workspace=@getpaseo/server`. Rebuild workspace declarations only if stale dependency types require it.
- [x] Verify worktree diff and original checkout status. Check `http://127.0.0.1:6767/api/health` without stopping or restarting it. Deliver the isolated branch/path and concrete verification results.

## Verification results

- Focused agent/process/protocol regression: 41 passed (baseline 25).
- Native image E2E: completed Read, correct left-red/right-blue identification, cleanup before terminal event. Native session `38460925651597058`.
- Original three-shape image: green triangle, orange circle, purple square; count 3. Native session `38460960995447298`; byte-identical file, mode 0600, directory 0700, removal before terminal event.
- Formatting, lint and server typecheck passed. Typecheck initially resolved older root-level dependencies; reusing the original checkout's matching server-package dependencies fixed resolution without source or lockfile edits. Vitest caches remain local to this worktree.
- Main checkout remains clean; shared daemon health is OK. No commit, merge, installation or service restart performed.
