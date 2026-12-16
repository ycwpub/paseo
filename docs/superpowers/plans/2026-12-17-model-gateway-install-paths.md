# Model Gateway Installation Paths Implementation Plan

> For agentic workers: use subagent-driven-development for the UI task and review. Track execution with the checkboxes below. Do not commit, merge, install a production build, or restart the shared daemon.

**Goal:** Require explicit confirmation of an inspected install plan and reuse user-selected Python, venv and LiteLLM paths.

**Architecture:** Add read-only installation inspection and single-use server-side confirmation tickets. Separate dependency discovery from installation, persist selected runtime paths with gateway configuration, and expose an editable form with a fresh confirmation plan.

**Tech Stack:** TypeScript, Zod, React Native, Vitest, Node child processes, Python venv/pip, existing uv bootstrap.

## Task 1: Isolate dependencies and prove the missing confirmation gate

- [x] Replace the worktree's root node_modules symlink with an overlay of dependency symlinks. Point @getpaseo workspace packages at this worktree; copy existing dist outputs locally. Build output must never reach the main checkout.
- [x] Add an operations.test.ts case calling `service.manage({ type: "install", port: 4300 })` and expecting a confirmation error with no installer invocation.
- [x] Run `node node_modules/vitest/vitest.mjs run src/server/model-gateway/operations.test.ts --root packages/server --bail=1 --maxWorkers=1`; verify the new assertion fails.

## Task 2: Extend the protocol and dependency inspection

- [x] In protocol/src/model-gateway.ts add ModelGatewayInstallPaths, ModelGatewayInstallation and an `inspect` action. Keep new install fields `paths` and `confirmationId` optional on the wire. Add optional status `installation` and optional feature `modelGatewayInstallPaths`.
- [x] Create server/model-gateway/installation-plan.ts and tests for the user-home pyenv default, tilde paths, existing interpreter/venv/package reuse, missing destinations, invalid existing paths, interpreter conflict and incompatible package imports.
- [x] Inspection only reads files and executes bounded local version/import probes. It never downloads, creates directories or stops a service. Return resolved paths, Python version, component operations and explicit validation errors.
- [x] Probe the package in the final interpreter with an explicit search path, validating its origin and proxy import. Existing incompatible targets are errors rather than silent fallback destinations.

## Task 3: Enforce confirmation and install exactly the approved plan

- [x] In service.ts issue bounded, expiring, single-use confirmation tickets for successful inspections. Bind tickets to port, resolved paths and the inspected component operations.
- [x] Reject missing, expired, changed or consumed tickets before beginning installation. Reinspect under the install lock; changed dependencies invalidate the ticket instead of authorizing additional work.
- [x] In installer.ts download missing Python to a sibling staging directory and relocate it atomically to the exact approved pyenv/custom directory. Keep uv bootstrap/download inside the confirmed plan. Do not change global Python or user executable aliases.
- [x] Create a missing venv using the selected interpreter; reuse an existing compatible venv. Install only missing/outdated LiteLLM at its approved directory, preserving external environments.
- [x] Update the existing operation tests to obtain confirmation and retain route preservation, retry, lock and recovery coverage. Add expired/mismatched/replayed ticket and environment-change cases.

## Task 4: Persist the selected runtime and keep autostart independent

- [x] Add runtime.json containing the actual venv interpreter and LiteLLM search path to the independent directory. The generated runner loads it and sets the package search path for its child interpreter.
- [x] Register LaunchAgent/systemd using that interpreter, including configuration rollback for runtime.json. Old installations lacking runtime.json continue to use their existing venv.
- [x] Add tests for custom paths, package loading, independent runner configuration, startup command escaping and restoration of an old runtime after update failure.

## Task 5: Implement the form and confirmation UI

- [x] Delegate only App model-gateway installation form files and their tests. The host capability is `modelGatewayInstallPaths`; the RPC contract is `inspect` then `install` with `paths` and `confirmationId`, and response status carries optional `installation`.
- [x] Use a plain TypeScript form model for port, three paths, async inspection revisions and the current plan. Field edits invalidate confirmation; polling cannot replace user input; stale checks and host changes cannot restore an old plan.
- [x] Show each component's final path/version/action, including installer downloads. Checking never installs. Show explicit confirm and cancel actions after successful checking.
- [x] Preserve the existing service controls on old hosts, while the new installation flow requests a host upgrade. Add browser coverage for edit/check/confirm, cancel, old hosts and background polling.

## Task 6: Review and verify

- [x] Update the existing model-gateway documentation and its feature inventory section.
- [x] Build client/protocol declarations locally, run changed protocol/server/App tests with one worker, and obtain a spec review followed by a code-quality review.
- [x] Run npm-script formatting, lint and workspace typecheck. Keep complete command logs outside the worktree. Do not run the full test suite.
- [x] Deliver an acceptance record under /Users/bytedance/paseo with the branch/worktree, tested behavior, results and remaining production-install boundary.
