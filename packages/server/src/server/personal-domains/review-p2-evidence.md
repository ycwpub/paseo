# Spec Review P2: Tone Binding ABA

Scope: `personal-domains/**` only. No shared files edited, commits created, dependencies installed, or daemon restarted.

## SQLite Evidence

Observed before the fix, using `openDaemonDatabase` on a temporary SQLite file and the real `ToneService`:

```json
{ "first": 1, "unbound": 2, "recreatedNone": 1, "replay": 2, "explicitNoneAfterReplay": false }
```

Observed after the fix with the same services:

```json
{
  "first": 1,
  "unbound": 2,
  "tombstone": { "version": 2, "removed": 1, "card_id": null, "card_version": null },
  "zeroRecreate": "CONFLICT",
  "recreatedNone": 3,
  "staleReplay": "CONFLICT",
  "explicitNoneAfterReplay": true
}
```

Rebinding now requires the revision returned by unbind. Version zero is valid only for a never-bound key. Tombstones are keyed by owner, level, and target; they release card references and are excluded from active binding lists and inheritance resolution. Explicit none remains an active binding.

Migration 2 appends the removed flag, preserving existing binding versions and explicit-none rows. Its minimum reader version is 2 because older readers would interpret tombstones as explicit none. Historical revisions already erased by the old hard-delete implementation cannot be reconstructed by this migration.

## Regression Coverage

`tones.test.ts` adds 11 tests using real temporary SQLite files, close/reopen, and independent connections:

- Bind v1, unbind v2, explicit none v3, reject old v1 card write and unbind; explicit none remains unchanged at owner/direction/task/agent levels.
- Reject version-zero recreation and failed card-version validation without changing persisted rows.
- Repeat unbind/rebind to v4/v5; inheritance resumes after removal and stops on active explicit none.
- Deny project/task/health scope and read-only mutation; isolate owners sharing a task target and levels sharing a target ID.
- Release deleted card references without treating tombstones as explicit none.
- Upgrade an actual version-1 SQLite database containing card binding v7 and explicit none v4; preserve revisions, advance to v5/v6, reject stale writes, and reject legacy readers.

The pre-fix regression runs failed as expected: rebinding with the unbind revision raised `CONFLICT`, and version-zero recreation incorrectly succeeded. The exact pre-fix ABA sequence above separately confirmed the stale write replaced explicit none.

## Verification

Run from `/private/tmp/paseo-persona-parity-20261212` on Node v24.18.0:

```bash
node node_modules/vitest/vitest.mjs run --config packages/server/vitest.config.ts packages/server/src/server/personal-domains/tones.test.ts packages/server/src/server/personal-domains/domains.test.ts packages/server/src/server/personal-domains/exports.test.ts --bail=1 --maxWorkers=1
node node_modules/typescript/bin/tsc -p packages/server/src/server/personal-domains/tsconfig.json
npm run lint -- packages/server/src/server/personal-domains/tones.ts packages/server/src/server/personal-domains/schema.ts packages/server/src/server/personal-domains/tones.test.ts
npm run format:check:files -- packages/server/src/server/personal-domains/tones.ts packages/server/src/server/personal-domains/schema.ts packages/server/src/server/personal-domains/tones.test.ts
```

Results: 37 tests passed across 3 files (11 new, 26 existing); scoped production TypeScript passed; lint reported 0 warnings and 0 errors; formatting passed. Temporary databases were removed after verification. No whole-repository suite was run.
