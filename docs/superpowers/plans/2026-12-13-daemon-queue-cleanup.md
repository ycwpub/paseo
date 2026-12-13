# Daemon queue cleanup implementation plan

Goal: fix the three persistent composer queue rows verified on n37-055-187.

The authoritative daemon store retains delivery and dismissal receipts. The composer displays only pending or uncertain records, refreshes while mounted without overlapping requests, and offers an explicit close action for unknown delivery. Closing does not cancel an accepted native turn. Same-ID reconciliation consults accepted timeline evidence; matching prompt text is never evidence. A proven busy admission before provider submission defers the same input rather than making it unknown.

- [x] Add failing component and hook regressions for terminal receipts, unknown close, automatic refresh, and cleanup of pending requests.
- [x] Add store/service regressions for closing unknown records with CAS and retained deduplication, same-ID delivery evidence, and deferred admission.
- [x] Update the manager fixture to actually finish the native turn, then test busy admission and timeline reconciliation.
- [x] Implement the smallest changes in daemon-queue-controls.tsx, use-daemon-queued-input.ts, queued-input-store.ts, queued-input-service.ts, agent-manager.ts, composer/index.tsx and feature-additions.ts.
- [x] Run the changed Vitest files with --bail=1 --maxWorkers=1, package type checks and changed-file lint/format checks. Record remote evidence and remaining delivery limits outside the source repository.

Work is authorized inline in an independent worktree. No commit, merge, install, daemon restart, or real queued-message mutation is part of this request.
