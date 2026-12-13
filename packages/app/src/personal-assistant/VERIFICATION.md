# Persona UI Verification

Date: 2026-12-12.
Worktree: `/private/tmp/paseo-persona-parity-20261212`.
Approved design: `docs/superpowers/plans/2026-12-12-persona-parity.md`.

This replaces the earlier report. Backend-supported operations are no longer
described as permanently disabled. This is UI integration verification, not
a claim that every external adapter or native device has been exercised.

## Ownership And Entry

Changes belong to `packages/app/src/personal-assistant/**`,
`packages/app/src/device-tools/**`, and `packages/app/src/personal-experience/**`,
plus the Persona route, one route registration, and minimal sidebar wiring.
The original host home and Agent conversation/permission screens are unchanged.
Other agents' server, protocol, client, and native changes are preserved.

The sidebar opens `/h/[serverId]/persona` using the current host, selected
workspace host, or first available host. Ten business sections use structured
inputs and existing `personaQuery`/`personaMutate` operations. There is no
general-purpose JSON editor, fabricated success, or duplicate approval UI.

## Current Wiring

| Area                   | Wired User Flows                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Assistant and tasks    | Existing Agent jump, original pending permissions, versioned todos/plans/dependencies, launch/recovery, evidence review and run controls.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Inbox                  | Keyset item/history pages, detail/source links, drafts, classification/folders/muting, done/undo, merge/unmerge, conversion and delivery gates.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Health                 | Explicit host-bound grant authorization/revocation; typed intake, workout and profile creation/read/update/delete with version checks. Device Health opt-in remains separate.                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Native devices         | Local settings call the existing `configureNativeHost` binding on supported clients; enrollment/pair admission, registered/advertised capabilities, independent Health opt-in, request inspection/cancellation and original Agent permission jump. No device-role claim, confirmation or receipt fabrication.                                                                                                                                                                                                                                                                                                                        |
| Extensions             | Signed catalog preview/dependency plan, explicit commit, installed package lookup, retained-version rollback and manifest-scoped start/call/stop. UI15 renders real components, vectors, model expressions/local updates, forms/progress and sanitized static HTML. An owned run is stopped even if startup finishes after navigation.                                                                                                                                                                                                                                                                                               |
| Mesh                   | Node/pool metadata, fenced reserve/renew/release and validation; native/lease history with opaque cursors and fixed time windows; authenticated open/lost/recover/close continuation. Recovery errors remain visible and retries preserve intent identity.                                                                                                                                                                                                                                                                                                                                                                           |
| Sources                | Mail folders/search, UID-based message access and attachment download; GitHub search/paging, issue/pull discussion context and supported mutations; configured adapter capability/error handling.                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Knowledge and domains  | Source/record/entity/point/learning cursors, revisioned editing and learning decisions, attachment size/digest verification and download. All page elements are editable; full page definition history, selectable restoration and `afterReadingId` metric paging are exposed.                                                                                                                                                                                                                                                                                                                                                       |
| Media                  | Recording controls/audio import/bookmarks/transcript, materials/citations/structured actions, minutes, typed weekly sources, independent summary/transcription/voice/calendar/subscription gates. Lists use supported offset pages. Segments load in batches beyond 100; incomplete or failed reads cannot enable finalization, and original sequence IDs are preserved. Subscription edits preserve grouping/destinations and item-state updates require source signatures.                                                                                                                                                         |
| Experience and sharing | Persistent preset/avatar-pack ID and revision; source-verified PNG pack previews and local preview sizes. Multiple typed card fields, repeated submissions, complete submission history, explicit action registration/get/deliver/cancel/recovery. Registration keys survive navigation by using the persisted submission ID; unknown/sent states cannot be blindly delivered again. Version-bound Assistant snapshots, protected-reply filtering, token read/revoke, owner review snapshots/predecessors, configured review URLs, quoted threads, public/internal visibility, revisioned resolution notes/ref snapshots and events. |

Mutation notices acknowledge only that the host returned a result and refresh
was requested. Actual execution/delivery is read from authoritative records.
Failed mutations remain errors. Unchanged failed intents retain their request
ID; a new successful card submission gets a new submission ID.

## Capability Boundaries

Query/mutation lanes must exist in the latest protocol and advertised operation
catalog. Mutations additionally use exact capability gates rather than a single
aggregate effects flag: extension market/execution, Health, task execution,
memory learning, inbox delivery, media transcription/materials/minutes/summary/
voice/calendar/cancellation/calls/subscriptions, mesh execution/continuation,
mail send, experience actions, and Assistant shares.

Capability availability is not permission approval. The server still authorizes
the original principal and native writes still require foreground confirmation.
Identity/scope/permission injection and non-finite request numbers are rejected
at the UI transport boundary.

## Confirmed Source Gaps

These are limitations of the current source contracts, not unsupported-platform
claims:

- Extension RPC has no full marketplace listing, installed-package enumeration
  or retained-version enumeration. Query by package ID and enter a retained
  version explicitly; trusted signed artifacts are still required.
- Mesh RPC has no pool-list or runtime-version-upgrade operation. Registration
  stores metadata, not a newly provisioned compute process. Continuation uses
  the existing authenticated transport and original session, not a new Agent.
- Media source lists/segments offer offsets, not keyset or snapshot cursors.
  The source caps offsets at 100000. A concurrent source change may require a
  reread; refresh invalidates accumulated segment pages. The UI cannot finalize
  from a partial segment history.
- Weekly source selection exposes recordings and the advertised typed todo/
  Assistant sources. There is no discoverable catalog for arbitrary weekly
  source IDs. Subscription tool discovery has no argument-schema catalog;
  recipes currently use structured known fields and empty tool arguments,
  not a raw JSON editor or invented required parameters.
- Page definition history is a full source list, and readings have keyset
  pagination. Page Office export remains unavailable because the source export
  path does not inject the required page scope; the UI must not supply identity
  fields. Direction/book/tone export and knowledge/mail downloads are wired.
- Avatar settings persist only `revision` and `avatar`. Pack tier is resolved
  by the source; tier overrides and persistent size settings have no source
  operations. Size choices in the UI are explicitly preview-only.
- Assistant sharing has source/create/read/revoke, but no share-list operation
  or public token-in-URL webpage. Its configured HTTP endpoint requires
  `Authorization: Bearer`; the UI does not fabricate a public share link.
  Review invites use a separately configured HTTPS review portal and fragment
  token, not an inferred hostname.
- Experience actions have registration and ID lookup, not an action-list
  operation. Reopening a submission reuses its stable registration key.
  Interrupted-action recovery marks uncertain results; it is not automatic
  redelivery. Original Agent conversations retain approvals.
- Native local settings are unavailable in the web client by design. Native
  system authorization, connection, claims, foreground confirmation and
  hardware execution remain owned by the existing native client.

## Fresh Verification

Commands run in this worktree after the latest UI edits:

- App directory: `npx vitest run --config src/personal-assistant/vitest.config.ts --reporter=dot`.
  **72 passed in 13 files:** 64 Chromium component tests and 8 request/model unit tests.
- Root: `npx vitest run --config packages/app/src/personal-experience/vitest.config.ts --reporter=dot`.
  **10 passed in 2 files**, using jsdom for reused components/models.
- Root: `npx oxlint --format unix` on the three owned UI directories, Persona
  route, host route layout and sidebar navigation. **Passed.**
- Root: `npx oxfmt --check` on the same scope. **Passed.**
- Root: `git diff --check --` on the same scope. **Passed.**
- App directory: `NODE_OPTIONS=--max-old-space-size=12288 npx tsc --noEmit --pretty false`.
  **Not a clean full-app check:** it reports only the following three
  diagnostics outside ownership; no diagnostics in the owned UI scope:
  `e2e/support/helpers/timeline-resume.ts:123` (`ArrayBufferLike` mismatch),
  `src/add-project-flow/searches.ts:98` and `:100` (repository choices missing
  `name`/`visibility`). These files were not changed.

Chromium exercises actual React Native Web components. New workflow tests
traverse the real `PersonaRpcClient` against fixture responses; some older
workspace tests mock the transport directly. Coverage includes failures and
capability restrictions, attachment digest rejection, UI15 SVG/HTML/forms,
late-start cleanup, mesh cursor/recovery, all page elements/history/readings,
101-segment finalization guards, repeated submits and stable delivery
registration across navigation. A media empty-string View rendering regression
was reproduced before its fix and now passes without those console errors.

Fixtures are not live services or hardware. No shared daemon connection,
real Agent execution, signed external artifact installation, mail/GitHub
mutation, calendar/voice delivery, native hardware run, production build,
installation, commit, merge, or daemon start/restart was performed.
