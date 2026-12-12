# Public SDK Extension Request

`UsageScopeSchema` in `packages/plugin/src/server/usage.ts` currently exposes
provider/model/env/launch but no native session identity. AgentDock's live
`/v1/magpie/route?session=` requires the actual upstream CLI/ACP session ID.
The Paseo agent UUID or encoded plugin persistence handle is not that identity.

Request to the shared host owner: add optional `nativeSessionId: string` to the
public session usage scope schema and documentation, populated from the running
provider's native identity, never a guessed agent ID. Include absent-ID behavior,
resume/identity changes, plugin-process serialization and usage account cache
isolation tests. Provider-config discovery without a running session must omit it.

The implementation already consumes that field when supplied directly, and supports explicit
`MAGPIE_SESSION_ID` in the session's effective environment. It never scans other
agents or borrows global session IDs. Distinct live sessions have distinct account
keys so routes cannot merge in the host usage cache. Missing identity falls back
only to an unambiguous configured provider and is labeled non-live.

The real HTTP tests prove the implementation independently of this missing host
wire contract. Until the schema and serialization are extended, automatic host
native-session routing is not claimed. Public provider identity propagation is
also requested in the Herdr plugin's SDK-REQUEST.md.

No shared SDK files are modified by this plugin-owned task.
