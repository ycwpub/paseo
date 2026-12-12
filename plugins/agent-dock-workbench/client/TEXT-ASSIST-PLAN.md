# Field-Integrated Assistance

- [x] Inspect AgentDock AiTextAssist and its editable/read-only coverage guard.
- [x] Trace the public creative model RPC and cancellable assistance subscription.
- [x] Implement a reusable native-safe control with contextual presets, preview/apply, cancellation, stale-result protection, and 20-step field-local undo.
- [x] Add an opt-in host field adapter and connect composer, editable system prompts, titles, schedules, and Lark prompts/regex.
- [x] Connect workbench board and companion text fields without assisting IDs, credentials, or configuration payloads.
- [x] Verify actual edited fields, cancellation, undo, record/host isolation, and targeted regressions.

Transport stays on public plugin context RPC/subscription APIs. Host controls select only an approved installation on the field's host. Assistance never saves or sends implicitly. No root-index or theme-consumer edits, suppression, commit, or installation.

Final verification: 18 field-assistance browser tests and 12 existing editor browser regressions; 76 app/source regressions; 62 shared/creative regressions; 10 board/companion UI regressions. App and scoped creative types, SDK build, and scoped strict lint/format pass. Broad plugin types still report the unrelated `herdr-provider/server/terminal-bridge.ts:78` timer type error. Details: `TEXT-ASSIST-VERIFICATION.md`.
