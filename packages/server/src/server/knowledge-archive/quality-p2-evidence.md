# P2 Attachment Read Evidence

Worktree: `/private/tmp/paseo-persona-parity-20261212`.
Edits confined to this directory. No shared protocol, configuration, documentation,
dependency, daemon, or commit changes.

## Failure Evidence

Before implementation, focused regressions failed on both ingestion and direct
publication: the oversized-file guard intercepted `readFile` before the existing
code could check the 32 MiB limit. The fixtures were real sparse files; the guard
prevented the unfixed code from allocating their content.

A separate before-fix regression changed attachment bytes at `body-written`.
Ingestion rejected the change, but `objects/` contained a published artifact.

## Passing Evidence

`archive-attachments.test.ts`: 30 tests passed on macOS with real temporary files
and the shared SQLite implementation. Filesystem interception delegates to real
handles and injects deterministic changes, without replacing storage.

- 32 MiB + 1 byte and 1 TiB sparse inputs: no attachment content reads, no buffer
  allocations of 32 MiB or larger, no objects or staging remnants, no records,
  versions, receipts, cursor advancement, or source revision changes.
- Direct publication independently rejects a 1 TiB sparse input and cleans staging.
- Symlinks, directories, and FIFOs are refused without content reads.
- Growth, same-content replacement, and symlink replacement between `lstat` and
  `open` are refused before attachment allocation.
- Growth, truncation, same-length rewrites, replacement, and symlink swaps during
  reading are rejected. Every requested read is at most 64 KiB.
- Changes between ingestion hashing and publication leave no published object or
  cursor movement, including replacement with identical bytes.
- Empty and exactly 32 MiB inputs remain accepted. Timestamp-only changes do not
  alter the content-based replay receipt.
- Oversized, symlinked, and concurrently rewritten stored attachments are refused
  by reads, corrections, and existing-object publication retries. The prior
  object, record revision, and cursor remain unchanged; staging is empty.
- All intercepted attachment descriptors are closed after success or rejection.

Four existing regressions also passed: physical publication and durable replay,
changed bytes without cursor advancement, attachment-preserving corrections with
corruption rejection, and corrupted-object retry followed by orphan recovery.

The module's strict TypeScript check passed. Scoped repository lint reported zero
warnings/errors; scoped formatting verification passed.

## Implementation Boundary

Attachment reads use a fixed buffer allocated only after regular-file and size
checks. Path and descriptor identity, size, and nanosecond modification/change
timestamps are checked before and after reading. Opens use no-follow and
nonblocking flags where available. Hashing remains buffer-based, capped at 32 MiB.
Sealed ingestion identity and expected hashes are checked before publication;
file identity is deliberately excluded from persisted replay hashes.

The same reader protects correction inputs, attachment retrieval, and collision
verification. Manifest/body read paths and shared integration files are unchanged.
No full repository suite or live daemon acceptance was run.

## Commands

Run from the worktree root:

```sh
npx vitest run packages/server/src/server/knowledge-archive/archive-attachments.test.ts --config packages/server/src/server/knowledge-archive/vitest.config.ts --bail=1
npx vitest run packages/server/src/server/knowledge-archive/archive-integrity.test.ts packages/server/src/server/knowledge-archive/archive-service.test.ts --config packages/server/src/server/knowledge-archive/vitest.config.ts --bail=1 -t 'publishes body|changed attachment bytes|corrections preserve attachments|publication retries'
node_modules/.bin/tsc -p packages/server/src/server/knowledge-archive/tsconfig.json --incremental false
npm run lint -- packages/server/src/server/knowledge-archive/archive-files.ts packages/server/src/server/knowledge-archive/archive-artifacts.ts packages/server/src/server/knowledge-archive/archive-service.ts packages/server/src/server/knowledge-archive/archive-attachments.test.ts
npm run format:check:files -- packages/server/src/server/knowledge-archive/archive-files.ts packages/server/src/server/knowledge-archive/archive-artifacts.ts packages/server/src/server/knowledge-archive/archive-service.ts packages/server/src/server/knowledge-archive/archive-attachments.test.ts packages/server/src/server/knowledge-archive/quality-p2-evidence.md
```
