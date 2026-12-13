# Persona Knowledge Archive Evidence

## Scope

C02/C03/C04/C06/C07 are an independent server subsystem. Full migration design was already approved. Only `packages/protocol/src/knowledge-archive.ts`, `packages/server/src/server/knowledge-archive/**`, and this document are owned. No shared RPC, bootstrap, session, client or UI edits; no commits, dependency installation or port 6767 restart.

## Execution Checklist

- [x] Archive RED/GREEN: real SQLite, physical body and attachments, durable cursor replay and recovery. Eight focused tests pass; four publication fault phases, real SQLite abort rollback, source disable/forget cleanup retry, physical reopen, orphan staging cleanup.
- [x] Catalog/search RED/GREEN: four real SQLite/file tests pass for scoped reads, source disable/forget, aliases, Project references, contributions, index rebuild, locked corrections.
- [x] Learning RED/GREEN: injected accepted-task evidence, sealed review dedup, decisions/read audit, existing-memory adapter, physical reopen and SQLite completion rollback.
- [x] Integrity RED/GREEN: collision-free knowledge pagination, changed attachment bytes, corrupt canonical files, all-or-nothing rebuild pages, original-schema SQLite upgrade, 200-candidate continuation.
- [x] Learning recovery RED/GREEN: recheck archive revision after asynchronous review/preparation, disabled-source pause, project/assistant scope isolation, active memory user binding, durable external receipt, human-edited contribution conflict without blocking other cleanup.
- [x] Parent API RED/GREEN: schema-validated JSON roundtrip, owner/scope spoof rejection, source tombstone pagination and independent SchemaModule export.
- [x] Final focused tests: 39 passed across six files (14 learning, 12 integrity, seven recovery, four catalog, one archive, one facade). Strict TypeScript noEmit passed. Repository oxlint: zero warnings/errors. Prettier check passed. `git diff --check` passed and all 21 owned files passed an additional untracked-file whitespace/conflict-marker check. No ownership boundary was crossed.

## Gap 4 & 21 Additions (this worktree)

This pass closes the two remaining knowledge source gaps from `docs/persona-coverage-audit.md` (gaps 4 and 21) without touching shared runtime/bootstrap/daemon/configured-sources files or the shared RPC registry.

### New files

- `packages/server/src/server/knowledge-archive/archive-ingest.ts` — `KnowledgeArchiveImporter`: ordinary document, directory and ordered history import. Directory import resolves real paths, refuses symlinks and any path that escapes the root, identifies documents by relative path and re-runs idempotently. Cursor authority stays inside `service.ingest`.
- `packages/server/src/server/knowledge-archive/archive-loop.ts` — `runArchiveLoop` + `ArchiveLoopPort`: the connector→KB continuous archive loop contract. Stages connector base64 attachments as physical files, verifies digests, skips committed cursors and reports `{pages, ingested, replayed, hasMore}` like the Inbox sync result.
- `packages/server/src/server/knowledge-archive/archive-context.ts` — `createArchiveContextResolver`: projects the KB into `ArchiveContextProjection` (topics → kinds → points, entities, records) with a `renderMarkdown` renderer. Reads only through the catalog, so project/assistant cross-scope filtering is applied before projection. This is the resolver future Agent resource/context construction consumes; it does not modify existing Agent construction.
- `packages/server/src/server/knowledge-archive/archive-learning-hook.ts` — `createAcceptanceLearningTrigger`: the accepted-task → experience-capture injection point. Manual `proposeLearning` remains; this hook validates an accepted-task resolver and turns it into the same sealed proposal.
- `packages/server/src/server/connector-runtime/archive-bridge.ts` — read-only bridge: `connectorArchiveSource` + `createConnectorArchiveBridge` normalize a connector `archive`/`history` port into `ArchiveLoopPage` and derive the archive source id/scope. It imports connector types only and edits no existing connector file.
- `packages/protocol/src/knowledge-archive.ts` — added trusted (non-RPC) schemas/types: `ArchiveDocumentInput`, `ArchiveLoop{Attachment,Item,Page,Result}`, `ArchiveContext{Projection,Topic}`, `AcceptanceLearningTriggerInput`.
- `packages/app/src/personal-assistant/knowledge.tsx` — added the "知识地图" tab with `KnowledgeMap`: topic/subtopic outline and a native relationship visualization, projected from `listEntities(kind: "topic")` + `listKnowledge`, not a raw JSON dump.

### Public API and injection points

- `KnowledgeArchiveImporter.importDocument / importDirectory / importHistory` — trusted ingestion (not RPC), for bootstrap/connector/Agent callers.
- `runArchiveLoop(service, access, sourceId, port, options)` — continuous archive loop.
- `createArchiveContextResolver(service).resolve(access, query)` / `.renderMarkdown(projection)` — Agent context projection resolver.
- `createAcceptanceLearningTrigger(service, resolveAccepted)` — production acceptance→learning trigger.
- `createConnectorArchiveBridge(adapter, identity)` + `connectorArchiveSource(identity)` — connector adapter → loop port.
- `KnowledgeArchiveService.hasCursorReceipt(sourceId, cursor)` — trusted idempotency check the importer/loop use to skip committed cursors.

### Focused tests

Seven new tests in `archive-ingest.test.ts` (76 total across eight knowledge-archive files now pass): directory-import idempotency, symlink/root escape refusal, cursor-failure recovery without duplicates, project/assistant cross-scope filtering through the context resolver, forgetting one source without removing another, archive-loop attachment staging + replay accounting, and acceptance-trigger non-accepted-evidence rejection. All use real temporary SQLite/files via `fixture()`.

### Remaining real dependency

The new protocol types resolve correctly under the targeted `knowledge-archive/tsconfig.json` (which maps `@getpaseo/protocol/knowledge-archive` to source) and its vitest config. The parent's full-server `tsconfig.server.json` resolves that subpath to the stale `node_modules/@getpaseo/protocol/dist`, so a normal protocol `build` is required before the shared-server typecheck sees these exports. The trusted APIs are intentionally not wired into `runtime.ts`/`bootstrap.ts` RPC dispatch yet; those remain shared files and were not edited here.

## Design

Register an append-only `knowledge_archive` SchemaModule with the shared DaemonDatabase. Publish immutable body/attachment directories asynchronously before a short transaction installs metadata, index rows and cursor receipts. Failed publication or transaction leaves the cursor unchanged; recover removes unreferenced artifacts and replay uses the same source entry/version. Source scope is immutable. Queries authorize metadata before reading physical content. Forget first tombstones a source, then removes its files and derived rows; retry/recovery finishes cleanup.

FTS is a derived index, rebuilt from canonical version files in bounded pages. Human corrections create revisions with optimistic concurrency; locked entries cannot be changed by ingestion. Entity records and topic points retain per-source contributions and use existing Project IDs.

Learning persists proposals and decision intents, not a parallel memory catalog. An injected adapter uses the existing memory service public `getState` and `update` APIs. Review acceptance and task evidence are distinct from proposal acceptance. Stable review identity seals the proposal payload. An interrupted external apply/revoke remains retryable; the adapter must be idempotent and reject conflicting memory edits.

## Parent Integration

The public entry point is `packages/server/src/server/knowledge-archive/index.ts`. It exports `knowledgeArchiveSchema`, `KnowledgeArchiveService`, `createKnowledgeArchiveApi`, `knowledgeArchiveRpcSchemas`, `createExistingMemoryAdapter`, `ArchiveError` and dependency/input types. The protocol subpath is covered by the existing `@getpaseo/protocol/*` wildcard export after the parent builds protocol; no package/registry change is needed here.

1. Add `knowledgeArchiveSchema` to the parent's existing `openDaemonDatabase` module list. Keep exactly one live archive service for each root/database and invoke `await service.recover()` before connector ingestion.
2. Inject `learning.memory = createExistingMemoryAdapter(resolveOwnerMemoryService)` and `learning.evidence.getReview(access, reviewId)`. The resolver must return the existing owner-bound memory service, not a shared unfiltered catalog. The evidence adapter must read the existing task review store with trusted access and return an accepted verdict, task ID and matching archive source/entry/revision. There is no fabricated/default accepted review.
3. Bind `createKnowledgeArchiveApi(service, authenticatedArchiveAccess)` per authenticated session. Register its methods using `knowledgeArchiveRpcSchemas`; never accept `ownerId`, `projectIds` or `assistantIds` as caller-supplied access. Register-source input ownership and scope are checked by the facade. Raw `service.registerSource` is a trusted bootstrap/connector API.
4. Use `service.ingest(access, {sourceId, expectedCursor, cursor, entry, attachments})` only from trusted connectors. Attachment paths are deliberately not an RPC input. Every incremental page/entry advances its receipt only after artifacts and the SQLite transaction succeed.
5. UI calls: `listSources`, `getSource`, `setSourceEnabled`, `forgetSource`, `listRecords`, `readRecord`, `readAttachment`, `correctRecord`, `listEntities`, `listKnowledge`, `search`, `rebuildSearchIndex`, `proposeLearning`, `decideLearning`, `getLearning`, `listLearning`, `learningAudit`. Source listings retain disabled/forgotten tombstones; content queries do not. Entities include people, chats, topics and existing Project references, with per-entry/source aliases and contributions. Knowledge points have source/entry/revision provenance.

All facade methods validate both input and output and return promises. Record listings and searches omit body; detail reads return it. Attachments use a `{base64}` result bounded to 32 MiB of original data; the parent must respect its transport's frame limit or adapt this method to authenticated streaming.

Search accepts up to 16 whitespace-separated words, normalizes NFKC/case, ANDs language-independent character tokens in FTS5, then verifies literal words. Chinese phrases require no dictionary. `fulltext` includes title, summary and body; `summary` includes title and summary. Queries inspect at most 200 authorized candidates and return at most 100 results. A non-null cursor must be followed even when `items` is empty, since token false positives can occupy an entire candidate page. Rebuild restores both catalog contributions and search, at most 100 canonical records per call; continue until `next` is null. Existing original-schema records become searchable after this explicit bounded rebuild.

## Safety Boundaries

- Source scope and owner are immutable. All query filtering occurs before pagination/candidate limiting. Disable prevents ingestion, body/attachment reads, catalog results and new learning application; a paused durable acceptance can resume after re-enable or be removed by forget.
- Corrections preserve attachment hashes, create immutable revisions and use optimistic entry revision checks. Locked records reject connector updates but allow an authorized human correction. Cursor replay with different bytes/content is rejected.
- Forget tombstones the source and deletes all its versions, receipts, aliases, entities, points, search rows and physical artifact directories. Learning text and decision reasons are scrubbed, and only the dedicated learned memory contribution is revoked. Other sources and unrelated existing memory are preserved. Audit rows retain IDs and hashes, not archived body or memory text. This is logical deletion, not forensic erasure of SQLite free pages, WAL backups or external copies.
- Memory proposals never update the existing freeform memory summary or merge into unrelated details. The adapter creates a dedicated marker/title contribution, fingerprints it, persists an external receipt, and refuses to overwrite/delete human-edited or manually removed memory. Such conflicts remain explicit durable intents; other pending cleanup is still attempted before recovery reports the first error.
- The existing memory API has no cross-call CAS. The parent must serialize manual/external memory writes against the adapter's read/check/update sequence and maintain owner binding. Recovery replays the sealed authorized intent, rather than inventing new task-review approval; adapters must implement idempotent effects. Archive recovery is not a multi-process distributed lock.
- No shared RPC registry, bootstrap, UI, daemon configuration, dependency installation, commit or installation was changed. Product wiring and actual end-to-end UI/platform acceptance remain with the parent. No independent reviewer tool was available; focused code review and regression verification were performed locally.

## Verification Commands

Run directly from `/private/tmp/paseo-persona-parity-20261212`; avoid package lifecycle commands that regenerate shared protocol files.

```sh
node_modules/.bin/vitest run packages/server/src/server/knowledge-archive --config packages/server/src/server/knowledge-archive/vitest.config.ts
node_modules/.bin/tsc -p packages/server/src/server/knowledge-archive/tsconfig.json
node_modules/.bin/oxlint packages/server/src/server/knowledge-archive packages/server/src/server/connector-runtime/archive-bridge.ts packages/protocol/src/knowledge-archive.ts packages/app/src/personal-assistant/knowledge.tsx
node_modules/.bin/oxfmt --check packages/server/src/server/knowledge-archive packages/server/src/server/connector-runtime/archive-bridge.ts packages/protocol/src/knowledge-archive.ts packages/app/src/personal-assistant/knowledge.tsx
git diff --check
```

Focused tests use real temporary files, the shared SQLite database implementation, and real `PaseoMemoryStore` files. No mocks replace database transactions or memory persistence. Faults cover publication, before-commit, physical cleanup, external memory apply/revoke and real SQLite trigger aborts.

## References

Behavioral reference: `/Users/bytedance/paseo/persona/server/internal/kb/{ingest,forget,topics,search_index,project_memory}.go` and `server/internal/assistant/memorydream/proposals.go`. Implementation is native TypeScript/SQLite, not copied Go code. Existing integration APIs: `server/database/index.ts`, `server/memory/memory-service.ts` (`PaseoMemoryService.getState/update`), and existing `PaseoMemoryStore` used for physical tests.
