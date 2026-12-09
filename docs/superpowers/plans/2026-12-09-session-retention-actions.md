# Session Retention Actions Implementation Plan

User authorized implementation in an independent worktree when reasonable.
Scope: automatic processing of successfully completed Agent conversations.

Worktree: `/Users/bytedance/paseo/.worktrees/session-retention-actions-20261209`
Branch: `feat/session-retention-actions-20261209`
Base: `6be46386210b7fc12ce9787c5165570ea0574c33`

## Completed Tasks

- [x] Extend Project policy with archive/delete action and channel schemas with
      exclusive `autoArchiveAgent` / `autoDeleteAgent`; preserve legacy archive semantics.
- [x] Verify protocol validation before/after implementation; final 165 tests passed.
- [x] Implement conditional session deletion within the existing lifecycle lane,
      protect active work, dependencies and durable pending inputs, and revalidate policy.
- [x] Fix shutdown-update persistence, queue admission versus destructive commit,
      serialized policy saves, and failure recovery; reproduce defects before fixes.
- [x] Connect isolated daemon scheduling and three-way Project/channel synchronization.
- [x] Implement shared fields on Project, substitute and group processor pages;
      mutually exclusive checkboxes, shared days, disabled-state preservation and capability gates.
- [x] Verify 170 form/model tests and 28 Chromium cases; visually inspect all three panels.
- [x] Verify real RPC execution, physical Agent file and SQLite history removal,
      unrelated Agent/Project/external file preservation, archive restoration and disposable restart.
- [x] Verify 52 server retention cases, plus focused checks after local lint refactoring.
- [x] Expand physical verification to three duplicate JSON paths, five SQLite history tables,
      completed and retired child history, and preservation of another parent's same-named child.
- [x] Run all workspace typechecks, targeted formatting/lint and `git diff --check`.
- [x] Normalize generated protocol files after typecheck; formatting-only differences disappear.
- [x] Preserve the existing 435 frozen budget and confirm zero source overlays.
- [x] Restore baseline attachments and relocate generated browser artifacts outside the worktree.
- [x] Document broader-suite failures and evidence boundaries without altering shared runners.
- [x] Write the verification report and retain the implementation uncommitted in its worktree.

## Verification And Limits

Report: `/Users/bytedance/paseo/session-retention-actions-verification-20261209.md`
Evidence: `/Users/bytedance/paseo/session-retention-actions-evidence-20261209/`

Broader suites include two failures reproduced on unchanged mainline code and an
unrelated Python dropdown browser timeout. Retention-specific suites pass.
Chromium editor clients are mocked; separate disposable-daemon tests verify actual RPC and storage.

No commit, merge, push, installation, external message or shared-daemon restart was performed.
