# Bamboo troubleshooting alignment

The installed public `life-settle-ai-assistant` CLI and its Runner own Bamboo
business states, original work items, evidence gates, publication/readback,
independent review, close and recovery. Paseo owns listening, local scheduling,
Agent lifecycle and the Project console.

## Entrypoints

| Trigger                                     | Entry                                                                                                           | Scope                                                                                            |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Realtime matched message / manual result ID | Parent consumes `bamboo guide alarm-troubleshoot-closed`                                                        | Precisely prepare/claim one result, then `verify-single-alert`; no group scan or directory drain |
| Scheduled / manual group scan               | Installed `bamboo groups-scan-and-troubleshoot`, then parent consumes `bamboo guide alarms-troubleshoot-closed` | Original group plan, work items, directory and date keys                                         |
| Directory polling                           | Parent consumes `bamboo guide alarms-troubleshoot-closed`                                                       | Configured directory and date lookback; no repeated group scan                                   |
| Interrupted or paused task                  | Original parent consumes `resume-auto-orchestration`                                                            | Original Workspace, result directory, work items and completed stages                            |

The two closed-loop names are guides, not executable all-in-one CLI commands.
The Agent performs LLM orchestration; CLI commands remain deterministic steps.

## Execution contract

- Resolve the public installed CLI on the process PATH or nvm. Resolve the Runner
  from that same installation and validate its command contract. Do not prefer
  Paseo's bundled copies or replace the installed upstream CLI.
- Store only local requests and artifact references in
  `$PASEO_HOME/plugins/bamboo-reconciliation-troubleshooter/workflow-requests.json`.
  A request is not a Base claim. The shared persistent task queue remains the
  sole Paseo lifecycle owner; the Runner owns external business states.
- Realtime messages do not write/claim Base before the single parent runs.
  Existing Base record lookups are read-only inputs to the public workflow.
- Persist and enqueue a group request before invoking the public scanner, so
  daemon interruption cannot orphan its original claim/scan checkpoint.
  Keep the original public stdout in the task Workspace `.tmp` and expose its
  path as the latest scan audit. Persist non-secret original scan inputs,
  including groups, directory, SOP, exact start/end times and date keys.
  Configuration edits must not change a recovery scan's inputs. If neither an
  original plan/checkpoint nor original scan inputs exist, leave recovery pending.
  Use supported `--scan-minutes`, `--end-time`, `--result-dir` and repeated
  `--date-key`, not invented flags.
- Serialize group scans with active Project execution. Realtime listeners may
  enqueue requests during scanning but cannot start a competing claim. Manual
  scans wait for active execution; concurrent scans return an actionable busy
  error. This prevents queued claims from blocking the active batch's drain.
- Use Runner-created work items without reconstructing or filtering already
  claimed batches. Parent guide stages handle report and SOP publication with
  physical readback, frozen independent review, Base close and notifications.
- Resume interrupted work instead of scanning, claiming or publishing again.
  Directory polling reuses an unfinished request for the same Project, directory
  and original dates, preferring the batch with original claimed work items.
  Pending, paused and failed tasks stay in that state until explicitly resumed;
  polling cannot create a replacement parent to bypass their recovery gate.
  The console distinguishes authorization, evidence and existing-processing
  blockers, and provides “继续原任务” for pending tasks. Batch scan titles do not
  treat the queue's default match count as a real scanned-message count.
  Resuming a Bamboo task refreshes the task list without deleting its original
  queue item. Structured audit classification ignores repair-policy instructions
  while retaining actual authorization blockers and notification failures.
  Manual retry of a paused/pending/failed task reuses the original task and parent
  Agent. Restore its persisted session before continuing after a daemon restart.
  An immediate pause/resume invalidates outcomes from the previous execution
  attempt; late verification success or failure cannot overwrite its queued retry.
  Keep recoverable parent Agents available until recovery completes, including
  tasks that exhausted automatic retries. An explicit manual retry remains
  eligible through scheduler retry promotion; it does not raise automatic limits.
  Legacy tasks without trustworthy original Workspace/claim/artifact references
  remain pending instead of preparing a replacement claim.
- Final completion requires the host's deterministic Runner verification and
  physical final artifacts, not an Assistant message or model-written ready flag.
  Single completion needs its scoped `single-summary.json`; batch completion
  needs `run-report.json` and both original drain ready flags. Missing, conflicting,
  unreadable or not-ready artifacts leave the local task pending.
- Preserve full Runner reports on tasks: metrics, daily Bases, consistency,
  business/notification close, production recovery and audit paths. Notification
  failure must remain visible and cannot imply completed closure.
- Use the configured existing or Project-dedicated bot credentials and Project
  network environment for host commands and parent Agents. Never place secrets
  in prompts. Do not switch every operation to user identity.
- Actual host receipts bind investigators and reviewers. State the real review
  mode and isolation. Prompt restrictions alone are `instruction_only`; they do
  not prove `tool_enforced` isolation.

## Product adaptations

- The three switches remain independent: realtime listening, scheduled scanning
  and automatic troubleshooting. Disabling troubleshooting keeps existing
  collection-only listening/scanning. The current upstream public group command
  always prepares claims and has no scan-only option, so that disabled mode
  intentionally retains Paseo's existing collection adapter.
- Parent task Agents use normal persisted Agent memory and the selected
  Assistant/Team identity. Each investigator/reviewer checks its own visible
  total index and relevant level overviews before declaring memory irrelevant,
  opens details on demand and validates history against current evidence.
  Do not copy another Agent's memory bodies or scope. Memory checks do not expand
  read, publication or close authority. See [memory](../memory.md).
- Argos retains its existing pipeline and separate
  [alignment contract](./argos-troubleshooting-alignment.md).

## Acceptance

1. Open Project → Bamboo 对账自动排查, select its bot and configure the attribution
   directory, SOP, groups and date lookback. Enable listening and troubleshooting.
   Deliver one matching alarm through that bot. The local task must start one
   parent with `alarm-troubleshoot-closed`; Runner must precisely claim its result.
2. Disable scheduled scanning and use the console's manual scan with a lookback
   and exclusion window. Verify the public scan audit contains that exact window
   and groups, and that the batch parent consumes the original plan. No SDK
   per-message ingestion or pre-claim may run in this mode.
   Retry a scan with missing stdout before any checkpoint exists after changing
   the configured groups/SOP. Recovery must retain the original arguments or
   remain pending when original inputs are unavailable.
3. Pause after prepare/publication, then retry the task. Verify unchanged task
   ID, parent Agent, Workspace, result directory and claim files. Completed
   stages must not be resent; scope recovery must not become a new scan.
   Repeat after restarting the test daemon and after exhausting automatic
   retries. The original provider session must resume with the selected bot and
   Project execution environment; manual retry must survive the next scheduler tick.
   For legacy tasks, verify original `bamboo-agent-runs` references are reused.
   Missing or ambiguous references must yield pending without a new claim.
   Pause while host verification is still pending and immediately retry. Let
   the old verifier succeed or fail; the queued retry must still run and advance
   its attempt count instead of accepting the old outcome.
4. Turn troubleshooting off. Listening and manual/scheduled collection may write
   collected records; no group closed-loop command or parent may automatically
   start. Turn listening off independently and verify history scanning still works.
5. Inspect physical final audits. A single task can complete while unrelated
   directory records remain init/processing. A batch can complete only when its
   final physical drain/report pass. Missing report, forged ready flag, wrong
   result/directory, review/readback blocker or notification failure must remain
   pending with the concrete failure.

These steps require configured business resources and actual authorized writes.
Unit/fixture tests and CLI guide/help checks do not constitute business acceptance
or installation of a new desktop build.
