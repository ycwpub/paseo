# Native Lark Migration Evidence

Verified 2026-12-12 in `/private/tmp/paseo-agent-dock-migration-20261212`.
This records implemented behavior and bounded native verification, not live-platform acceptance.

## Upstream Comparison

Reference: `/Users/bytedance/paseo/agent-dock/apps/server/src/`.

- `lark/listener.ts`: side conversation and regex reply routing, root and delivered-thread continuation, main-session reuse, source badges, progress and quiet output.
- `lark-avatar/service.ts`: account-bound reaction routes, existing main-session requirement and local independent sessions.
- `lark/card-layout.ts` and `lark/output-plugins/`: schema-2 markdown source tags and locked interactive responses.

## Implemented Capabilities

| Capability                      | Native implementation                                                                                                                                                                                                                                                                                                                                                            | Evidence                                                                                                                                                    |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Avatar account reactions        | `native-personal.ts`, native service factory, existing account credentials and listening-mode policy. Ask cards lock account version, bot/app/chat, message and operator; first route wins. Main requires an existing live account session. Independent sessions are reused per account/source scope; results stay local.                                                        | `native-personal.test.ts`, native service arbitrary-source reaction test, reaction route and duplicate callback tests.                                      |
| Side-thread continuation        | Native parent-linked Agent creation; root and incoming-topic mappings are persisted before prompting. The streaming delivery receipt records the real returned thread ID before completion. Unmentioned follow-ups pass the continuation gate without replacing the parent conversation.                                                                                         | Native service side-parent, unprefixed follow-up and newly-delivered-thread tests; ledger reopened from disk.                                               |
| Regex main and thread           | Main uses native group session scope and reuses its existing Agent. Thread uses rule/root scope and continues without another regex match. Main responses do not acquire the source topic. `first_only` and `every_match` retain distinct trigger semantics.                                                                                                                     | Native regex reply-mode and follow-up tests, trigger ledger tests.                                                                                          |
| Exact native turn observer      | `native-host.ts` reads only accepted user timeline rows with the exact turn ID and provider prompt. Missing/rejected/mixed sources are refused. `turn-observer.ts` retries attribution only after a real start event, fences takeover and stale events, and drains on close.                                                                                                     | Exact-row, mixed-origin and start/acceptance-race tests; native service observer tests.                                                                     |
| Group CLI and MCP               | `group-entrypoint.ts` generates a self-contained CLI/stdio-MCP client and a loopback-only native broker. Every call validates `PASEO_AGENT_IDENTITY` with `readLarkInvocationContext`, resolves the latest invocation, and rechecks native ownership, access and scope. Members, peers, history, wait, send and reply are exposed. Caller-selected bot/chat fields are rejected. | Generated CLI and MCP subprocess tests; stale-invocation/credential/injected-authority tests; native group ownership and topic reply tests.                 |
| Provider capability gate        | Native creation injects `paseo_lark_group` only when the provider client advertises `supportsMcpServers`. CLI remains available through the generated invocation skill and native prompt. Tool availability and sends separately require bot settings.                                                                                                                           | Native creation tests for both provider capability values.                                                                                                  |
| Shared plugin output submission | `createLarkNativeHost` calls the installed plugin RPC registry's `output.submit`, requires the locked operator and explicit acceptance. Existing durable output cards retain duplicate/foreign-scope fences.                                                                                                                                                                     | `native-registry.test.ts` runs a real installed plugin, accepts valid submission, rejects wrong instances and disabled plugins; native card callback tests. |
| Badges, quiet and mentions      | Schema-2 markdown `<text_tag>` badges escape arbitrary origin labels. Progress does not mention the requester; terminal output mentions only a valid open ID. Scheduled turns suppress initial progress and quiet terminal markers, with explicit override policy.                                                                                                               | Output schema/escape/mention/quiet tests and scheduled native observer tests.                                                                               |
| Unknown card preparation        | Durable `cardPreparation` intent is written before remote creation. Uncommitted outcomes fail closed after reopening; no card recreation or fallback send. Definite results and original UUID survive cancellation and restart.                                                                                                                                                  | Native conversation transport and delivery store persistence-failure, late-result, cancellation and reopen tests.                                           |

## Bootstrap Ownership

Only Lark import/construction wiring was edited in `server/bootstrap.ts`:

- Import `createLarkNativeHost`.
- Supply native manager timeline rows, durable Lark destination lookup and `pluginRuntime.invokePluginRpc` in the existing Lark service host.
- Supply `agentDockSupportsMcp` from `providerSnapshotManager.getAgentManagerProviderState().clients[provider].capabilities`.

Plugin startup, workbench ingress and protection wiring belong to the root task and were not changed by this Lark work.

## Verification

- 357 tests passed, 19 suites; no skipped cases or unhandled errors in the final bounded run.
- `npm run typecheck` in `packages/server`: passed.
- `npm run lint -- --deny-warnings packages/server/src/server/channels/lark`: 311 files, zero warnings/errors.
- Whole-file `bootstrap.ts` lint remains blocked by three root-owned workbench ingress errors at line 1481: `promise/no-callback-in-promise` twice and `promise/always-return`. No Lark construction diagnostic was reported. The ingress hunk was left untouched per ownership; the root task must resolve it before claiming whole-bootstrap lint is clean.
- Repository formatter applied to owned changed files; no lint/type suppressions added.
- Older asynchronous store/transport tests now await initialization, writes and terminal completion explicitly; fail-closed stores are reopened for recovery rather than silently reset.

Final raw logs:

- `/private/tmp/paseo-lark-final-tests3.log`
- `/private/tmp/paseo-lark-final-types3.log`
- `/private/tmp/paseo-lark-final-lint3.log`

Reproduce tests from `packages/server`:

```sh
npm run test:unit -- src/server/channels/lark/lark-channel-service.test.ts src/server/channels/lark/agent-dock src/server/channels/lark/lark-client-adapter.transport.test.ts src/server/channels/lark/lark-bot-capability-requirements.test.ts src/server/channels/lark/lark-channel-transport.test.ts src/server/channels/lark/lark-conversation-transport.test.ts src/server/channels/lark/lark-invocation-context.test.ts src/server/channels/lark/lark-history-skill.test.ts src/server/channels/lark/lark-delivery-service.test.ts --config src/server/channels/lark/agent-dock/vitest.config.ts --maxWorkers=1
```

## Acceptance Boundary

No external Lark messages, real platform callbacks, shared daemon restart, installation, commit or merge was performed. Live credentials/platform policy, real card rendering and real provider-process MCP acceptance remain deployment acceptance checks, not proven by isolated native tests. The CLI broker uses the existing trusted-local-process identity boundary; it is not an OS sandbox against the same Unix user.
