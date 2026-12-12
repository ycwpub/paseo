# Magpie Usage Source

Optional native Paseo usage source for Magpie gateways. Uses the public usage
SDK, validates the real host manifest and bundles/evaluates with Paseo 0.19.2.
It only reads configuration and gateway APIs; it does not install or start Magpie.

## Reference Capability Comparison

Compared with `agent-dock/apps/server/src/magpie-usage.ts`:

| Capability                                                 | Adapter status                                                                                                                   |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Gateway discovery and safe normalized origins              | Implemented; environment and XDG gateway.json                                                                                    |
| Claude aliases/custom home/environment precedence          | Implemented                                                                                                                      |
| Codex TOML/custom CODEX_HOME and credential re-read        | Implemented using a TOML parser                                                                                                  |
| OpenCode custom provider/config paths/fallback config.json | Implemented; strips selected client provider prefix                                                                              |
| OMP default model YAML                                     | Implemented using a YAML parser                                                                                                  |
| Magpie applied.json fallback                               | Implemented when no session/config model is available                                                                            |
| Provider/group selection                                   | Explicit provider or unique model owner; same-provider configured groups only, labeled as non-live fallback                      |
| Dynamic `/route?session=`                                  | Implemented; URL-encoded session identity, fresh lookup on every fetch, live concrete provider/model overrides configured groups |
| Fingerprint and authenticated quota APIs                   | Implemented; auth only after 401/403, redirects rejected                                                                         |
| Origin-bound in-memory credentials                         | Implemented; no tokens in inputs/reports; file/global route changes cannot borrow another origin's login                         |
| Quota windows, balances, text notices and shared pools     | Implemented; case-insensitive providers, stable window IDs, no fabricated quota                                                  |
| Disabled accounts and masked active-account indication     | Implemented; latest served account, then today's busiest account                                                                 |
| Gateway calls/errors/tokens/cache/cost/credit statistics   | Implemented as native UsageReport details                                                                                        |
| Source selection, official fallback, refresh/cache UI      | Delegated to Paseo's native usage-source infrastructure; no duplicate AgentDock cache/UI subsystem                               |
| Live routed model and rate-limit diagnostics               | Implemented; matched model, route/attempt 429 warnings, explicit non-live fallback                                               |

Missing or non-Magpie endpoints return unavailable/error, not guessed percentages.
Configured group fallback is used only if every member resolves to the same
provider; it never claims to know the actual served model or live route.

Live routing uses an explicitly supplied `nativeSessionId` or session-scoped
`MAGPIE_SESSION_ID`. The current host schema does not yet propagate native IDs
automatically; see SDK-REQUEST.md. The plugin never borrows a global session ID,
uses a Paseo UUID as native identity, or caches one session's route under another
session's account. Route 404/null/error cannot turn ambiguous groups into a guessed
provider. A concrete route overrides even an unambiguous configured group.

## Verification

- Shared test command: `vitest run plugins/herdr-provider plugins/magpie-usage-source`
  passes 78 tests in 10 files. Magpie contributes 28 tests. Includes an actual local HTTP server and on-disk Codex TOML,
  default fetch, 401 authentication retry, quotas/statistics, redaction, redirect
  rejection, origin changes, stable IDs and real host compilation/evaluation.
- `server/http.test.ts`: 10 actual local HTTP tests. Live route changes from
  OpenAI to Anthropic change quota selection from 35% to 75%; route and attempt
  429 produce warning details. Tests cover URL encoding, distinct session account
  keys, explicit nativeSessionId, absent/global identity, null/404/503/429 routes,
  explicit-provider fallback, and redirect rejection before credential forwarding.
- Production and test-inclusive Magpie `tsgo` configurations pass.
- Both plugin directories pass oxlint with no suppressions.
- Both plugin directories pass `oxfmt --check`.

The simulator is not Magpie itself. No `magpie` binary or standard configuration
was found locally. Actual-engine/platform verification remains open. No global
install, shared-daemon restart, commit, or edit outside the two owned plugin trees.
