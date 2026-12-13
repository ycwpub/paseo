# Personal Domains Evidence

Date: 2026-12-12. Worktree: `/private/tmp/paseo-persona-parity-20261212`.

## Scope And Status

- [x] Owner-scoped direction tree, linked task/agent goals, state/progress aggregation, optimistic updates and logical manager succession with durable handover events.
- [x] Typed factbook slots, validity/expiry, exact retry handling, same-book replacement chains, withdrawal and publisher/self-write policy.
- [x] Rulebook roles, stable priority rendering, expiry, review dates and immutable revision snapshots including withdrawal.
- [x] Tonecard owner/direction/task/agent inheritance, explicit none, confirmed/version-pinned bindings and wording-only guardrails.
- [x] Dynamic pages with owner Keep, versioned typed patches, watch/readings, routine binding, pause, metadata-only edge/cooldown alerts and definition restore that leaves readings, alerts, routine binding and kept state intact.
- [x] Separate health schema and permission scope; live actor/owner grants checked inside every data transaction; intake, training and profile CRUD; aggregate-only summaries, metadata-only notifications and deletion tombstones.
- [x] Deterministic DOCX/XLSX snapshot exports and independent physical-file ZIP/XML readback.
- [x] Public server facade, service exports, protocol types/method allowlist and independently registerable SQLite SchemaModules.
- [x] Authoritative task/Agent aggregation with owner isolation, deleted-reference degradation, inheritance/takeover ownership transfer and durable events (gap 10).
- [x] Deterministic fact/rule/tone prompt-fragment builder and page watch/routine/alert executor with an injectable clock (gap 10).
- [x] Codex goal generation/dedup/reconcile transport seam and Agent-behavior UI entry in the personal assistant (gap 10).
- [ ] Parent daemon/RPC/client/UI integration and actual Word/Excel application or native health-device acceptance. These are outside this exclusive file scope.

Only `packages/server/src/server/personal-domains/**`, `packages/protocol/src/personal-domains.ts`, `packages/app/src/personal-assistant/domains.tsx` and this evidence file were edited for this task. No commits, dependency installation, shared-file registration or shared daemon operations were performed.

## Parent Integration

Server entry point: `packages/server/src/server/personal-domains/index.ts`.

```ts
import {
  PersonalDomains,
  personalDomainSchemas,
  PersonalDomainError,
} from "./personal-domains/index.js";

// Add the modules to the parent's existing database module list before opening it.
const database = openDaemonDatabase({
  path,
  modules: [...existingModules, ...personalDomainSchemas],
  logger,
});
const domains = new PersonalDomains(database);
const result = domains.call(trustedPrincipal, "directions.tree", {});
```

`personalDomainsSchema` (`personal_domains`) and `personalHealthSchema` (`personal_health`) are also exported individually. The facade creates no database, process, timer, scheduler or delivery transport. The parent owns database lifecycle and supplies principals derived from trusted authentication and authorization, never from RPC input. Direct service methods are available on `directions`, `books`, `tones`, `pages`, and `health`; `publicMethods()` lists the exact dispatcher allowlist. `PersonalDomainMethodSchema` and the corresponding type are in the protocol file. Unknown/prototype/internal methods are rejected with `UNKNOWN_METHOD`; strict input schemas reject unknown fields with `INVALID_INPUT`. Mutations use `expectedVersion: 0` for create and the current positive version for updates.

Domain operations require `scope: "personal"` and `domains.read`/`domains.write`. Project/task/health principals cannot read ordinary domain stores. Health management requires the owner actor in personal scope with `health.manage`; authorize/revoke operate only on grants, not health bodies. Health reads/writes require `scope: "health"`, the respective `health.read`/`health.write` capability, and `healthGrantId` referencing a live matching owner/actor grant with that permission. Revocation takes effect on the next operation. Health summaries and notices are still health-only; the parent must not broadcast them to general project/task channels.

For pages, `scopeId` is required on every direct page operation and is checked against the stored owner and scope. Keep, pause, restore, routine binding and deletion require the owner actor. Routine actors can write data but cannot rename or change watch definitions; routine IDs must match both the binding and non-owner actor. Readings do not advance the definition version. Repeated reading IDs with identical content are idempotent; changed content conflicts. Historical readings remain stored but cannot re-arm a newer alert evaluation. Restore creates a fresh definition revision, never restores reading/alert tables or historical routine configuration. `remove` is explicit hard deletion, not a recently-removed-page recycle bin.

`domains.export(principal, { source, id, format, scopeId?, role?, history? })` returns `{ filename, mimeType, bytes, sha256 }`. Sources are `direction`, `book`, `tone` and `page`; formats are `docx` and `xlsx`. Page export requires `scopeId`. Book history includes replacement/withdrawn facts and all rule revisions; role selection applies to each rule revision. No health source is accepted. The parent owns authorized file storage/downloads and preview routing. Exports never accept filesystem paths or fetch remote content. Each format uses stable entry ordering and ZIP timestamps, escaped Unicode XML and no volatile author/time properties. XLSX strings, leading zeros and formula-looking text remain literal; numbers exceeding Excel's 15-significant-digit precision remain exact text. Ordinary numeric and boolean cells retain their types. Exports are bounded to 10,000 rows, 50 columns and 16 MiB, with Excel's cell-text limit enforced.

The parent must supply the authoritative task/Agent source (and, for takeover, the ownership transfer hooks) through `PersonalDomainOptions.authority`; this module records stable links, validates owner isolation and aggregates authoritative state, but it does not start or reassign live Agents itself. The parent scheduler lifecycle and notification transport are not installed by routine binding or alert insertion.

## Agent Behavior API And Injection Points (gap 10)

The gap-10 files are `authority.ts`, `agent-context.ts`, `codex-goals.ts` and `page-executor.ts`. They are exposed as `PersonalDomains` properties (`authority`, `prompt`, `executor`, `codex`) and also as RPC methods `authority.validate`, `authority.aggregate`, `authority.takeover`, `context`, `runRoutine` and `watch` (registered in `index.ts` and listed in `PersonalDomainMethodSchema`).

- `AuthoritySource` (`{ task, agent, transferTask?, transferAgent? }`) is the authoritative truth seam. `AuthorityService.validate` rejects any goal whose linked task/Agent belongs to another owner (`FORBIDDEN`); `aggregate` returns per-goal `GoalAuthority` flags (`missingTask`/`missingAgent`/`crossOwner`/`authoritative`) and merged authoritative state/progress without crashing on deleted references; `takeover` cascades a manager change through the subtree, transfers linked ownership/execution after the commit, and records `direction.taken_over` and `goal.transferred` events.
- `PromptContextService.build` renders factbooks and rulebooks into stable prompt fragments (fixed book/slot ordering, role filtering) and resolves the tone card through the task/Agent/direction/owner inheritance chain, preserving explicit none (`toneExplicitNone`).
- `PageExecutor.runRoutine` writes one reading from a kept/unpaused page's watch metric at an explicit `at` and returns the alerts that reading newly produced (deduped by the shared `pd_alert_state` cooldown); `watch` returns per-page watch states without mutating alerts. The clock is the `DomainOptions.now` injection; the parent's scheduler calls these steps.
- `CodexGoalSync` derives a deterministic generation from the goal wait state (`codexGoalGeneration`), sends only changed generations through the injected `CodexGoalTransport`, marks failures without retrying them, and re-arms once on `reconcile`.

`PersonalDomains` is constructed with `new PersonalDomains(database, options)`; `options.authority` and `options.codexSync` are the new injection points, both optional. `runtime.ts` currently constructs it with no options, so these seams are inert until the parent supplies them. The app-side `persona-rpc.ts` operation allowlist is not part of this exclusive scope, so the Agent-behavior UI previews through the already-allowed `books.renderFacts`, `books.renderRules`, `tones.resolve`, `pages.patch`, `pages.writeReading` and `pages.alerts` operations; the new `context`/`runRoutine`/`watch`/`authority.*` methods are server-ready for the later unified wiring.

## Verification

Run from the worktree root:

```sh
./node_modules/.bin/vitest run packages/server/src/server/personal-domains --config packages/server/vitest.config.ts --maxWorkers=1
./node_modules/.bin/tsc -p packages/server/src/server/personal-domains/tsconfig.json
./node_modules/.bin/oxlint packages/server/src/server/personal-domains packages/protocol/src/personal-domains.ts packages/app/src/personal-assistant/domains.tsx
```

`domains.test.ts`: real temporary SQLite files, independent connections, atomic stale/cycle/owner rejection, reopen persistence, successor events, fact retries/replacement/expiry, rule revisions/reviews/roles, tone precedence/none/stale confirmation, Keep/patch/routine/paused/readings/restore, alert edge/cooldown behavior, health grant spoof/revoke/permissions, CRUD/deletion and notification redaction.

`exports.test.ts`: real temporary DOCX/XLSX files; `/usr/bin/unzip -t`, independent JSZip CRC verification, DOM XML parsing, relationship target checks, Unicode/table readback, leading-zero/formula-literal/large-number/number/boolean cells, all export sources, rule revision history, owner/scope rejection and identical bytes after SQLite reopen. Temporary files are removed after each test. Production code uses only existing Zod and Node APIs; the already-available JSZip/XML parser dependencies are test-only. Python Office readers are not installed, and no dependencies were installed. This proves ZIP/XML and semantic cell/text readback, not Word/Excel visual acceptance or general Office editing compatibility.

`agent-behavior.test.ts`: real temporary SQLite with an injected authority source and explicit clock. Covers cross-owner rejection, deleted task/Agent reference degradation, takeover/inheritance events and ownership-transfer hooks, deterministic fact/rule/tone fragments with explicit-none tone inheritance, routine alert dedup inside the cooldown, and restore never rolling readings back.

Final verification: 47 tests passed across 5 files (19 domains, 11 tones, 7 exports, 4 pages, 6 agent-behavior); scoped TypeScript check passed; Oxlint reported 0 warnings and 0 errors on the changed files. No whole-repository tests or shared daemon were used. The initial 9-test suite was observed failing on the missing entry point; additional owner-consent/handover, precise-number and rule-history regressions were observed failing before their fixes.

## Persona References

Reference snapshot: `/Users/bytedance/paseo/persona`, downloaded 2026-12-11; no assertion about today's remote HEAD. This implementation is written in Paseo TypeScript and SQLite, not copied Go code.

| Behavior                               | Reference                                                                                                                 |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Directions and linked task progress    | `server/internal/assistant/direction_tree.go`, `direction_progress.go`, `directions.go`, `direction_tree_leaders_test.go` |
| Factbook configuration/self-write      | `server/internal/assistant/factbooks/{doc.go,config.go,rpc.go}`, `docs/assistant/factbooks.md`                            |
| Rules and tone binding                 | `server/internal/assistant/rulebooks/rulebooks.go`, `tonecard/tonecardadapt/tonecardadapt.go`, `tonecards/plan.go`        |
| Kept pages, versions, routine/readings | `server/internal/db/assistant_pages.go`, `server/internal/assistant/pages_routine_test.go`                                |
| Page routine lifecycle and data grant    | `server/internal/assistant/pageroutine/{host.go,pages_routine.go}`                                                          |
| Codex goal sync and prompt context       | `server/internal/assistant/{codex_goal_sync.go,context.go,direction_progress.go}`                                          |
| Health intake/training/privacy context | `server/internal/db/{health_intake.go,health_strength.go}`, `docs/assistant/health.md`                                    |
| Office generation/readback             | `server/internal/modules/office/office/{docx.go,xlsx.go,check.go}`                                                        |

Persona's factbook policy package explicitly does not define a fact ontology/validity interpretation; Paseo's typed slots and replacement validation are the requested local contract. Logical direction-manager succession here is not Persona's proposed hot binary/process handover: `docs/assistant/manager-handover.md` labels that proposal as design. The export surface is deliberately a controlled domain-snapshot table, not arbitrary Markdown, formulas, images, external file conversion or lossless Office editing. Health training currently records activities/duration and profiles, not HealthKit or the complete strength-exercise planner. No native-platform, UI or transport-completion claims are made.
