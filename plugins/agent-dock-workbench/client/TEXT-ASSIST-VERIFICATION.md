# Field-Integrated Text Assistance

Implemented in `/private/tmp/paseo-agent-dock-migration-20261212`. Reference: AgentDock `apps/web/src/AiTextAssist.tsx` and the editable/read-only source coverage guard in `ai-text-assist.test.ts:218-241`.

## Behavior

`client/text-assist.tsx` exports reusable `TextAssistControl` and `TextAssistField`. Six contextual modes support instructions and concise/structured presets, lazy model configuration reads, cancellable streaming, explicit preview/apply, stale-result protection, no-op detection, length limits, timeout handling, and a capped twenty-value field-local undo stack. Changing records, hosts, or plugin installations discards pending results and undo state. Disabling/unmounting a field releases active subscriptions. Applying never saves or sends.

`packages/app/src/plugins/text-assist.tsx` supplies an explicit-host adapter through the installed, approved workbench plugin and public `PluginRpcProvider`. There is no active-host fallback, private daemon transport, or credential discovery in field controls. `FormTextInput` is opt-in and uses its actual editing handle plus normal change callback. Password fields cannot opt in. `ComposerTextAssist` reads the actual external draft store and writes through `replaceUserInput`, only in chat mode.

## Field Map

| AgentDock editable surface | Paseo implementation                                                                                     |
| -------------------------- | -------------------------------------------------------------------------------------------------------- |
| Composer                   | Native chat composer message draft                                                                       |
| SessionPane                | Workspace/tab/agent title rename adapters                                                                |
| PromptTemplates            | Instruction template name, description and content                                                       |
| PromptEditor               | Agent profile name/system prompt/notes; assistant name/description/prompt; host additional system prompt |
| ScheduleDialog             | Schedule name and agent prompt; Lark reminder name/message                                               |
| LarkConfigPanel            | Group processor name and reply prompt; prompt-variable extraction regex                                  |
| LarkRegexTriggerDialog     | Rule regex and AI admission description                                                                  |
| LarkAvatarPanel            | Substitute name/custom prompt/disclosure; user-identity substitute name/prompt                           |
| Board dock/modals/detail   | Workbench board name/description, card title/note and agent instruction                                  |
| Companion                  | Nickname, task title/instructions/acceptance criteria, side-chat message and outgoing draft body         |

Read-only message/history views remain unassisted. IDs, credentials, search filters, structured configuration JSON and Bash/terminal commands are not treated as authored text. Regex previews show flags/explanation, but apply updates only the selected pattern field, not adjacent settings.

## Verification

Run app tests from `packages/app`, using its configured setup and platform aliases:

```sh
../../node_modules/.bin/vitest run --project browser src/plugins/text-assist.browser.test.tsx src/components/ui/form-field.browser.test.tsx src/composer/input/text-input.web.browser.test.tsx
../../node_modules/.bin/vitest run --project unit src/plugins/text-assist.source.test.ts src/agent-profiles/settings/agent-profile-form-fields.test.tsx src/components/rename-modal.test.tsx src/screens/settings/agents/instruction-templates-section.test.tsx src/screens/settings/assistants/assistants-section.test.tsx src/components/schedules/schedule-integration.test.ts src/schedules
```

- **30 browser tests passed**, including 18 new tests exercising real editors, Lark reply/regex fields, `BoardsPanel`, and `CompanionPanel`. Public SDK hooks/provider are real; only the installed-plugin transport and host-injected unused UI exports are fixtures. Tests assert current-field replacement, unchanged neighboring fields, explicit apply, cancel/late events, field-local undo, stale draft protection, host/record/install isolation, unmount/disable, delayed model reads, malformed events, timeouts, presets, no-op, length limits and history cap. Composer tests mount its real editing input plus external-store adapter, not the entire composer page.
- **76 app/source tests passed**, including AST checks that every mapped native field binds assistance to its editable input and that workbench IDs/JSON and read-only viewers remain excluded.
- **62 shared/creative tests passed**: `node_modules/.bin/vitest run plugins/agent-dock-workbench/client/text-assist.test.tsx plugins/agent-dock-workbench/server/creative --maxWorkers=1 --testTimeout=60000`. This also compiles the full plugin client and evaluates the full server entry; its native export fixture starts and closes an isolated daemon, not the shared daemon.
- **10 board/companion UI tests passed**: `node_modules/.bin/vitest run plugins/agent-dock-workbench/server/boards/panel.test.tsx plugins/agent-dock-workbench/server/companion/ui.test.tsx --maxWorkers=1 --testTimeout=60000`.
- App `tsgo --noEmit -p packages/app/tsconfig.json` and scoped creative `tsgo --noEmit -p plugins/agent-dock-workbench/server/creative/tsconfig.json` pass. `npm run build --workspace=@getpaseo/plugin` passes. Strict `oxlint` and `oxfmt --check` pass on the 26 task-touched source/test files, without suppression or lint configuration changes.
- Broad `tsgo --noEmit -p plugins/tsconfig.json` fails only at untouched `plugins/herdr-provider/server/terminal-bridge.ts:78`: `Property 'unref' does not exist on type 'number'`.

Initial root-config app test invocations lacked app aliases/setup and failed; the proper app-project runs above pass. The full server compilation exceeds the default five-second test timeout and passes with the documented sixty-second limit. Existing test-environment/deprecation warnings remain visible; none are suppressed.

No live external model call, installed desktop/mobile acceptance, full app production build, commit, installation, or shared-daemon restart is claimed. Theme consumers and root plugin entries were not edited by this task; pre-existing worktree changes remain intact.
