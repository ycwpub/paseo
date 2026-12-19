# Provider And Model Management

## API Provider Hierarchy

The API provider list offers New, Edit and Delete. Settings opens an independent route for each
provider, model and Agent. The provider page has separate technical-information and model-list
sections; the model page has separate model-information and Agent-list sections. Lists sit outside
the forms. Each New/Edit action opens a fresh page with an immediate-parent return action. Route
parameters preserve stable model IDs and support deep links and refresh. Saving a new record replaces
the creation URL with its saved identity. Invalid or removed selections show a notice rather than
opening a creation form. Provider fields are the name, API credential reference, base URL and wire
protocol; model fields are endpoint, label and context budget. New models start without Agent bindings.
Catalog/setup overlays retain their existing sheet presentation and share the same form models.

Connection mode and terminal creation belong to each model's Agent binding (`agentSettings`).
Missing settings inherit the legacy provider fields, preserving existing routing and terminal
behavior. Explicit settings produce terminals pinned with `--model`; disabling one binding's
terminal does not disable another model's terminal. Runtime selection projects that binding's
proxy before transport and Project checks. Remove Agent unbinds only that model and keeps its
siblings and models. Existing guarded native deletion remains a separate explicit choice for
provider/model removal. The optional `modelAgentSettings` capability gates new Agent operations.

## Settings And Picker

Host provider settings and the shared model picker offer provider/model labels, additions and
removal. Model labels do not change IDs. Picker actions remain separate from model selection;
New Task rejects a model removed from the current ready catalog before consuming its draft.
Management requires the host's `modelProviderManagement` capability. Older hosts retain existing
selection and configuration behavior, show an upgrade message, and receive no management mutation.

Compatible API providers (persisted as `arkConnections`) have a built-in provider type and a provider label independent of their models. The current built-in type is Ark (`providerType: "ark"`); legacy connections default to `ark`, and the provider editor exposes a type selector for future types. Each model has a stable local ID,
case-sensitive endpoint and optional metadata/context window. Add-model locks the existing provider
identity; duplicate endpoints preserve saved labels and metadata and merge Agent bindings. The host
returns the actual saved connection ID. An empty provider remains visible and editable but has no
executable command, terminal entry or selectable model until a model is added back.

Managed API terminal profiles carry their Agent icon, including model-specific profiles and
retained connection aliases. Previously saved profiles without an icon resolve it from their
managed connection identity and Agent prefix; renamed labels and Node launcher commands do not
affect recognition. Explicit user-selected icons retain priority. Labels identify the Agent and
provider; multiple providers are distinguished by their provider names. Model names and endpoints
are not appended to terminal labels.

Compatible API provider model lists display the endpoint, API-returned model name and configured
display name together, with explicit labels and wrapping on narrow screens. Missing API metadata
prompts a model test; an absent display name is shown as unset. These fields retain their separate
meanings even when their values match. Listing models does not make additional model requests.

Ordinary providers store labels in `modelLabels`, model removals in `excludedModels` and provider
removal in the `excluded` tombstone. Existing commands and configuration are retained. Add-back
removes the requested exclusion and adds missing model metadata without replacing existing entries.
Catalog refresh does not discard the last discovered models. A persisted save remains successful
when refresh fails; the UI reports a refresh warning instead of claiming the save failed.

## Persistence And Concurrent Edits

Ark connection normalization deduplicates by normalized service URL, wire API and API-key
environment-variable reference, never by secret value. Existing connection/provider/model aliases
retain saved executable commands and session bindings. Explicit-ID edits resolve the canonical
connection; legacy references are connection-qualified so equal model names cannot cross owners.
Ambiguous migrated aliases without an explicit selection or historical default reject.

The disk conflict guard compares managed providers after applying the same inferred thinking
capabilities as startup. Old configuration can omit these derived fields without blocking a
context-window edit. Explicit thinking options and all other provider changes still participate
in conflict detection; only a successful save writes the context window.

Ordinary exclusion and add-back use `addExcludedModels`, `removeExcludedModels` and
`addAdditionalModels` PATCH operations. The config-store queue resolves them against current state,
not a caller snapshot, preserving unrelated concurrent exclusions, additions and metadata. Legacy
replacement arrays remain accepted. Within one patch, removals win over exclusion additions;
additional models are inserted only when the ID is absent from configured and additional models.

## Removal And Native Ownership

Confirmation identifies the affected provider, models and Agents. Native cleanup is unchecked on
every opening; cancel writes nothing. Ark removal defaults to `scope: "paseo"`. Explicit
`scope: "agent"` targets one supported Agent and optionally one `modelId`, validates ownership,
and cleans only eligible inactive managed artifacts. Retained models and their shared files survive.
Active runtimes keep their pinned snapshot and files until their native child exits.

Ownership records bind connection, model, Agent, PID/activity and SHA-256 artifact hashes beneath
private runtime directories. Cleanup rejects escaped paths, symlinks, nonregular files, hard links
and changed hashes. Transaction failure restores private backups without overwriting external
replacements. No process is killed by deletion, and no global native configuration writer exists.
Ordinary-provider native synchronization is explicitly unsupported; its control is disabled with an
explanation. Neither removal path promises to edit a user's global CLI configuration.

## Runtime Selection And Leases

Create, resume, import, switch and reload carry the selected model through AgentManager and the
Project gateway. Unknown selections reject before replacing the old session. Import prepares
discovered models before writable resume while preserving original persisted metadata and IDs.
Codex, Claude Code and TRAE CLI native requests use the selected endpoint; OpenCode uses its managed
provider/canonical-model pair whose native configuration maps to that endpoint. Native echoes map
back to the selected local ID.

Each launch uses a unique private runtime directory and a registered selected-model snapshot.
Matching protocols connect directly by default; a provider can also select an independent local
LiteLLM service or an external gateway. Protocol mismatches require a gateway. There is no embedded
model-conversion proxy or model gateway lease. Strict Project mode authorizes the actual destination
before launch and retains OS/network egress enforcement; a shared local gateway is rejected in that
mode. External-gateway upstream access belongs to the gateway. Direct CLI credentials cannot be
revoked by destroying a former proxy lease. Runtime files and registration are released after child exit.
See [independent model gateway](./model-gateway.md) for installation, persistence and migration.

## Module Ownership And Verification

- `protocol/ark-models.ts`, `ark-model-normalization.ts` and `provider-model-management.ts` own
  contracts, canonical identities and optional atomic operations.
- `server/ark/` owns normalization, persistence preparation, selection, native launch, transport,
  runtime ownership. `server/model-gateway/` owns connection routing, independent installation,
  login-service lifecycle and persistent CLI profiles. `agent/ark-session-import.ts` adapts the shared importer;
  `provider-model-management-patch.ts` owns ordinary queued PATCH resolution.
- `app/provider-settings/internal/` owns management forms, lifetime guards, details, actions,
  catalog restoration, picker integration and current-selection validation. Shared screens and
  adapters retain their existing ownership and entry points.
- `protocol/scripts/refined-record-validation.mjs` preserves refined-record Zod validation and
  issue paths through explicit generator wiring; generated output is still repository-formatted.

Focused local tests cover concurrent persistence, alias restoration, guarded deletion/rollback,
native protocol/process fixtures, model import and Chromium settings/picker/New Task flows.
These are not real vendor-binary or real Ark-service acceptance. Earlier kernel sandbox coverage is
separate from the native-client fixtures. Known unrelated baseline store/lifecycle failures and the
frozen shared-file budget must be reported separately, not hidden by test exclusions or overlays.
