# Bamboo public closed-loop integration

User approved implementation on 2026-12-02. Develop in the isolated
`feat/bamboo-public-closed-loop-20261202` workspace; do not commit, publish,
restart the production daemon, or send business messages during development.

## Contract

- Listen to messages and enqueue local single-alert requests. The parent Agent
  consumes `life-settle-ai-assistant bamboo guide alarm-troubleshoot-closed`.
  The Runner creates and precisely claims the real work item. Paseo must not
  synthesize work items or mark the Base record processing first.
- Scheduled/manual group scans run the installed public
  `bamboo groups-scan-and-troubleshoot` command with the configured groups,
  exact scan window, directory and SOP. Preserve its original plan and work
  items. The parent consumes `guide alarms-troubleshoot-closed`.
- Directory polling also uses the batch guide, without scanning groups again.
- The parent follows the shared publication, readback, SOP, frozen review,
  close and recovery stages. Only physical `single-summary.json` or
  `run-report.json` with `ready_to_report_complete=true` can complete a task.
  Single-alert completion must not depend on a directory drain.
- Persist only local request/reference metadata for queue recovery. Reuse
  original result directory, work items and Agent on retries; do not re-scan,
  re-claim or publish already finished stages.
- Preserve the three independent switches, selected bot credentials, memory
  scope, existing pause/cancel behavior and Argos behavior.
- When troubleshooting is disabled, keep existing collection-only behavior:
  upstream currently provides no public scan-only command. Do not invoke
  groups-scan-and-troubleshoot in this mode.
- Resolve the installed public CLI/Runner rather than bundled script copies.
  Do not describe instruction-only review as tool-enforced isolation.

## Work

1. Add installed public CLI resolution, command argument construction,
   parent-guide execution and physical final-audit validation with regressions.
2. Add a persistent local request adapter and connect scan records to the shared
   queue; remove Bamboo's use of the custom business pipeline.
3. Pass selected bot/network environment into the parent Agent. Keep shared
   identity and memory scoping.
4. Update product inventory/alignment documentation and acceptance steps.
5. Run focused regression tests, server typecheck/build and installed CLI
   read-only runtime verification. Review specification compliance, then quality.
   State clearly which business/installation checks have not been executed.
