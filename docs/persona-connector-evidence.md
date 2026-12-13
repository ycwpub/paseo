# Connector and MV3 Evidence (2026-12-12)

Worktree: `/private/tmp/paseo-persona-parity-20261212`.
Ownership: `packages/server/src/server/connector-runtime/**`,
`packages/browser-extension/**`, `packages/protocol/src/connector-runtime.ts`, and this file.
No shared bootstrap/manifest changes, commits, production installation, or daemon restart.
Other parallel modules and pre-existing generated-protocol changes are not part of this delivery.

## Implemented Surface

- E09-11 `ConnectorService`: explicit `read/search/actions/archive/history/threads/files/settle` capability declarations. Missing implementations, duplicate declarations, unsupported calls, and history without archive fail. Legacy adapters default to read only. Calls are fenced before/after awaits, and actions require a bounded description, operation ID, and parent approval before execution. Owner/scope registration, bounded pages, in-flight coalescing, source-version replay, and Inbox-owned transactional cursors remain intact.
- E09-11 `createConnectorChannel`: declared thread, inbound/outbound file, text/button approval, reply-only and text-length capabilities. Send/ask carry chat/thread/reply targets; file reads are limited to 4MiB. Unsupported features fail before transport. `sent` requires a provider message ID; `unknown` stays unknown. Parent bindings own the actual channel clients and delivery idempotency.
- `createConnectorInbox`: uses the parent's existing Inbox options/classifier; permission and abort guards run again inside the SQLite write transaction after asynchronous classification. Do not substitute an unguarded Inbox.
- `ConfiguredConnectorRegistry`: durable explicit opt-in, credential references rather than credentials, unique owner/scope/kind/account, revision fencing, configure/list/restore/sync/watch/revoke/stop. Revocation disables future reads but does not delete previously ingested items. Shutdown also fences pending factories.
- E15 Mail: real ImapFlow multi-mailbox reads (up to eight), UID search with before-UID pagination, folder discovery, MIME parsing, UIDVALIDITY-aware cursors, read-only BODY.PEEK, per-message 8MB preflight, IDLE connection per mailbox, cancellation and close. Same-validity cursors do not move backwards. Attachment bytes are retained as immutable source-scoped SQLite BLOBs by `MailAttachmentStore`, not discarded after MIME parsing. Default budgets: 4MiB per artifact, 64MiB and 2,000 artifacts per source. Quota admission fails without evicting referenced bytes. Attachment-bearing mail fails explicitly without a durable store; the cursor cannot advance past that failure.
- Mail send: Nodemailer composes real MIME and submits SMTP DATA, persists the claim/acceptance, then appends the identical MIME to the configured Sent mailbox. `sentMailbox: null` means the provider manages Sent. Receipts distinguish SMTP acceptance, rejected recipients, Sent success, failure, and unknown outcomes. An uncertain SMTP send or Sent APPEND is never repeated automatically; only failures before issuing APPEND can retry the Sent step. Interrupted claims are reported as unknown. `MailSendService` accepts an optional per-message `approve(input)` gate; when present it runs before any credential resolution or persistence, so a declined decision writes nothing and sends nothing.
- Mail compose/reply decision: `summarizeMailSend` reproduces the original owner-decision card summary, `approveMailSend` builds the validated `approval` reference (approvalId/summary/decidedBy/decidedAt), and `buildMailReply` derives a quoted `Re:` reply draft with `inReplyTo`. `MailSendRequestSchema` now carries an optional non-breaking `approval` field.
- Multi-account credentials: `parseMailAccountBindings` accepts either the legacy single-account daemon config or an array of explicit per-account `{ account, imap, smtp?, sentMailbox? }` entries (1-8, no duplicate accounts, SMTP/IMAP user must match). `mailConnectorPorts` yields fenced `resolveMail`/`resolveMailArtifacts` for `createConnectorFactories`, and `resolveMailSendConnection` yields the send-side `{ smtp, imap, sentMailbox }` for the same account.
- Watch lifecycle: `MailWatchLifecycle` fences `start()`/`stop()`/state over a connector's IDLE `watch` port, and falls back to bounded `readPage` polling when no watch port exists. It records `failed` plus the error and never auto-reconnects; the parent owns backoff and restart.
- E17 GitHub: notification pagination and original issue/PR bodies plus paginated issue comments, PR reviews and inline review comments (100 entries/page, ten pages/list). Responses are streamed with a 4MB per-response bound. Search and thread reads are callable capabilities. Raw events contain reason triage and explicit `read/merged/closed/request_withdrawn` settlement evidence; `settle({ threads })` rechecks requested notification IDs without performing writes. Human/bot mentions, bot-authored review requests, team mentions, assigned work and authored review states follow Persona's distinctions. Ambiguous authored activity returns tier `model`, not invented urgency. URL origin and conversation pagination paths are validated before credentials are sent; errors do not become successful empty pages.
- Lark/WeCom: `OriginalsReadPort` maps authorized originals to stable source identifiers, raw JSON, sender/thread provenance, withdrawals, and attachment metadata. It deliberately does not invent a second channel client or ingest rendered bot summaries.
- E19 iMessage: local read-only SQLite mapping retains full raw items and sender/self/chat/thread/deletion provenance; withdrawn items suppress attachments. Metadata-only attachments are preserved even without a local file. Remote Macs use a parent-authorized command port, not a daemon-local Messages path. The adapter validates Persona's actual `connector.changes` batch/next/more shape, merges all chat associations, retains raw chat metadata, and exposes `connector.chats`, `connector.older` and `connector.search`. In Persona's wire contract `reply_to` is preview text, not an ID: it is kept in raw JSON while the stable chat ID is used for thread provenance. Archive starts a bounded changes scan up to 36,500 days back; ordinary sync initially covers 30 days.
- E16 Browser: actual MV3 worker and popup, parent QR authorization bridge, capability-proof pairing, selected-text annotation, full DOM element picker with relative navigation, Shift multi-selection, Space passthrough, region selection, context menus and viewport-scaled screenshot cropping. Drafts and frozen upload attempts persist until exact committed receipts arrive. Only the exact extension popup can invoke runtime actions; real browser testing verifies injected page code cannot invoke unpair or retrieve stored tokens. Capture checks the active tab and URL before/after screenshot acquisition. No background harvesting or automatic upload.

## Parent Integration

Import the server surface from `connector-runtime/index.ts`. No listener, scheduler,
credential store, token format, or shared RPC registration is created by this module.

1. Include `connectorRuntimeSchema` alongside `personalInboxSchema` when the parent opens its existing `DaemonDatabase`. The module stores source configurations, browser receipts, mail operations and attachment BLOBs; Inbox owns items/versions/cursors. An appended migration creates artifact storage without changing previous migrations.
2. Construct `createConnectorInbox({ ...parentInboxOptions, database: db })` using the same classifier and policy as the parent's Inbox.
3. Build `createConnectorFactories({ resolveMail, resolveGitHubToken, resolveOriginals, resolveMailArtifacts, resolveAuthorizedSSH })`. Resolvers receive full owner/scope/credential/source settings and must enforce ownership. `resolveMailArtifacts(source)` should return a `MailAttachmentStore` with current source authorization. `resolveAuthorizedSSH(source)` returns an `AuthorizedCommandPort` for the configured machine. `createAuthorizedCommandPort({ authorize, command })` executes the parent's fixed executable/argv without a shell, bounds stdout to 8MiB and runtime to 15 seconds, and fences revocation. The parent chooses the SSH command, framing and authorized machine; payloads cannot choose an executable. Missing resolvers fail. Local iMessage uses the host's `sqlite3` binary.
4. Construct `ConfiguredConnectorRegistry({ db, inbox, factories, authorize, approveAction?, onWatchError })`. `authorize` must validate authenticated access, not request fields. Call `restore()` at startup, `sync()` on the existing scheduler, `watch()` for mail push, and `stop()` on shutdown. `capabilities(identity)` and `call(request)` expose declared operations with registration/revocation fencing. Parent `approveAction` owns durable approval and operation-id idempotency; this module does not fabricate a write client. Watch errors surface; parent supervision owns reconnection/backoff. A stopped registry is not restartable.
5. Construct `BrowserCaptureService({ db, inbox, authorize: authorizeBrowserScope, now })` and mount `createConnectorHttpRouter` on the existing loopback Express listener. Supply existing bearer `authenticate(req)`, synchronous `isAuthorized(req, identity)` for commit-time revocation, and exact extension `allowedOrigins`. Optional `pairing: BrowserPairingPort` delegates start/poll/confirm to the parent's own authorization scheme. The parent must validate private proofs, enforce consent/expiry/rate limits and issue revocable credentials; the router issues no tokens and stores no auth state. Missing QR integration returns 501. Do not allow wildcard origins or create a second token system.
6. Optionally construct `MailSendService({ db, authorize, resolve, approve? })`. The resolver returns `{ smtp, imap, sentMailbox }` and must verify the configured mail source/credential and permitted From address. Authorization must check source opt-in and current access. SMTP acceptance cannot be undone by local revocation. When `approve` is supplied it is the per-message owner/model decision gate (the original `mail_send` approval callback); a declined decision fails before any credential resolution or persistence. Without `approve` the direct-send behavior is unchanged.
7. Multi-account and watch wiring: parse daemon credentials with `parseMailAccountBindings(raw)` (legacy single object or account array), then pass `mailConnectorPorts(bindings, { authorize, artifacts })` into `createConnectorFactories`. Supply `resolveMailSendConnection(bindings, account)` to `MailSendService`. Wrap a connector's watch with `MailWatchLifecycle({ connector, onChange, pollIntervalMs?, onError? })`; the production caller starts/stops it, and reconnection/backoff stay parent-owned. Compose/reply helpers (`summarizeMailSend`, `approveMailSend`, `buildMailReply`) are pure and shared by any product composer.
7. `createConnectorApi({ sources, captures, mail? })` additionally exposes `capabilities(value, context)` and `call(value, context)`. Parent RPC handlers supply authenticated context; payload owner/scope is overwritten. Existing configure/list/revoke/sync/submit/sendMail remain available. Mail API checks enabled source kind. Lark/WeCom `OriginalsReadPort.features` can supply search/actions/archive/history/threads/files with explicit capabilities. Construct `createConnectorChannel` separately around the parent's authenticated channel transport.

The protocol exports `connectorRuntimeConfigRegistry`, `connectorRuntimeApiRegistry`,
and schemas/types for configured sources, settings, sync results, browser batches/receipts,
and mail requests/receipts. These are registration inputs, not changes to shared codegen.
Mail settings: `{ mailboxes: ["INBOX", "Archive"] }`; GitHub: `{ baseUrl? }`;
iMessage: exactly one of `{ databasePath, sqliteBinary? }` or `{ machine }`; originals adapters: `{}`.
Every source must explicitly set `enabled`; secrets belong only in a parent credential resolver.

### Callable Arguments

- Mail search: `{ operation: "folders" }` or `{ operation: "messages", mailbox, query, limit?, beforeUid? }`. Message search returns original events, `hasMore`, `beforeUid`, `uidValidity`. Use only configured mailboxes. Files: `{ ref }` returns persisted `name/mediaType/size/digest/contentBase64`, with owner/scope/source isolation and revocation checks.
- GitHub search: `{ query, page? }`; threads: `{ url }`; settlement: `{ threads: [numericNotificationId] }`. Raw triage/settlement is evidence for the parent's classifier and lifecycle logic; this module does not automatically settle an Inbox task.
- Remote iMessage threads: `{ limit?, before? }` lists chats, or `{ chat, limit?, before? }` reads messages. History uses the latter shape. Search: `{ query, limit?, days? }`. Archive: `{ cursor?, limit?, days? }`; retain the returned cursor. Result shapes are validated against Persona's wire types, not arbitrary JSON treated as success.
- Generic calls use `{ connectorId, operation, args, operationId? }` plus authenticated owner/scope injected by the parent. Actions require `operationId` and approved `describe` before `execute`; parent transports must preserve unknown external outcomes instead of resending automatically.

### Browser HTTP Contract

- `GET /api/connector-runtime/browser/identity` with the parent's existing bearer returns `{ ownerId, scopeId, capability: "connector_browser_v1" }`.
- `POST .../browser/pairing/start` accepts `{ name }` and delegates to the parent. Response: `{ id, secret, expiresAt: epochMilliseconds, authorizationUrl, qr: { rows: binarySquareRows } }`. The authorization URL is supplied by the parent and must not contain the private secret. No QR encoder/auth server is invented here.
- `POST .../browser/pairing/poll` accepts `{ id, secret }`; confirm also requires `{ number: sixDigitString }`. Result is `pending/scanned/confirm/denied/voided/expired`, or `{ state: "approved", token }`. The approved token is accepted only after a separate authenticated identity-capability check. Private proofs remain in trusted extension storage and never enter the public URL, rendered QR data or page scripts. Local cancel/unpair does not revoke a server-side credential; parent revocation remains separate.
- `POST /api/connector-runtime/browser/batches` with the same bearer submits `{ batchId, drafts }` and returns `{ batchId, status: "committed", draftIds, committedAt }` only after Inbox and receipt persistence.
- Unauthorized/revoked/colliding/invalid/unavailable requests return 401/403/409/400/503. A lost receipt is retryable with the exact same batch. Drafts remain until the returned ID set exactly matches the frozen attempt.
- At most 20 drafts, 16,000 aggregate text code points including all annotations, 16 selected element annotations/draft, four PNG/JPEG screenshots, and 1MB decoded bytes/screenshot. Crops clamp to the visible viewport, use actual image-to-CSS scaling, and resize to at most 1,600 pixels per side. URLs must be HTTP(S), without credentials/query/fragment. Text/screenshots may still contain sensitive information.
- Extension transport is credential-free loopback HTTP, with either an existing bearer offer or optional parent QR authorization. Secrets use trusted-context-only `chrome.storage.local`. Queue cap 200 drafts, receipt history 100; storage errors surface. Context-menu errors are shown in the action badge/title. No automatic upload.

## Verification

Scoped run on 2026-12-12: nine connector-runtime server files / 34 tests passed, plus
five new files / 13 tests for multi-account parsing, watch lifecycle, compose/reply,
and the approval reference/gate; three browser-extension files / five tests passed
(including two actual Chromium tests). Protocol compilation, server typecheck,
owned-path formatting, and lint all exited 0. These are targeted connector checks,
not a full-repository or live-provider acceptance run.

Initial missing-module failures were observed before implementing the extension queue.
Regression failures reproduced unauthorized writes after classification and ambiguous
Sent-append retry state before the fixes. Chromium additionally exposed an illegal
unbound `fetch` invocation that Node-only testing did not catch.

Final verification commands (root unless indicated):

```sh
npm exec --workspace @getpaseo/protocol -- tsc -p tsconfig.json --incremental false
npm run typecheck --workspace @getpaseo/server
npm run format:check:files -- packages/server/src/server/connector-runtime packages/browser-extension packages/protocol/src/connector-runtime.ts docs/persona-connector-evidence.md
./node_modules/.bin/oxlint --format unix packages/server/src/server/connector-runtime packages/browser-extension packages/protocol/src/connector-runtime.ts
```

From `packages/server`:

```sh
./node_modules/.bin/vitest run src/server/connector-runtime
```

From `packages/browser-extension`:

```sh
node --test core.test.js pairing.test.js chromium.test.js
```

Server coverage: real temporary SQLite, read-only source SQLite subprocesses, four
separate Node process lifetimes for source restore/replay/revoke and browser receipts,
local authenticated HTTP to the actual capture router, GitHub Link pagination/errors,
paginated PR comments/reviews/inline reviews and settlement variants, explicit SPI approval/capability fencing,
Channel thread/reply/approval/file HTTP contracts, authorized remote Mac command processes,
Lark/WeCom adapter originals, real TCP IMAP UID search/folder discovery/two-mailbox IDLE notifications,
SMTP DATA/MIME/Sent append, lost DATA/APPEND acknowledgements, and commit-time revocation.
Attachment tests compare exact decoded bytes after database reopen, reject foreign owners,
oversized artifacts, exhausted quotas and missing stores. Remote command tests cover invalid JSON,
nonzero exit, cancellation, withdrawn messages and multi-chat mapping.

Browser coverage: three Node queue/pairing tests and two Chromium tests.
The MV3 test uses the actual manifest, pairs through the
popup and real worker, evaluates selected-text annotation on a real page, seeds the
draft through trusted extension storage, then restarts the entire browser and verifies
the identical pending attempt is retried. It then pairs through the QR popup/worker path
and checks injected page code cannot unpair/read secrets. Its QR matrix/authorization and receipt endpoints are local fixtures,
not a scan against a live parent auth server. The separate DOM test clicks elements,
navigates relatives, Shift-selects, cancels, selects a region and crops actual Chromium screenshot pixels.
It does not claim to exercise `chrome.tabs.captureVisibleTab` or a Chrome toolbar/context-menu gesture;
the separate server integration test exercises the same queue against the real router/SQLite.

## Limits and Reference

- This is the requested connector/capture surface, not full Persona parity. Shared daemon bootstrap, settings UI/RPC wiring, scheduler installation, credentials/OAuth onboarding, and packaged dependency staging belong to the parent and were not edited.
- No live mail, GitHub, Lark, WeCom, or personal Messages account was used. Lark/WeCom tests validate the adapter contract, not live provider delivery. OAuth refresh and mail provider quirks need real-account acceptance.
- IMAP sync ingests new UIDs and detects UIDVALIDITY changes. It does not mirror flags, expunges, moves or account deletion. Artifact bytes are available through the files capability, not a new download HTTP endpoint. Parent packaging must supply the durable store; quota exhaustion requires deliberate owner cleanup or a raised budget, not silent eviction.
- Multi-account parsing and the watch lifecycle are production-ready seams, not live bindings: the shared `daemon-ports`/bootstrap still construct a single-credential mail factory and no `MailWatchLifecycle` caller. Those shared files are not owned here and remain the parent's unified-wiring step. The compose/reply UI and the per-message `approve` reference are exposed; the model that produces a `decidedBy: "model"` approval reference is an external provider dependency (U).
- Unknown SMTP/APPEND outcomes require owner/provider reconciliation; no automatic recovery guesses delivery. Multi-process claims are enforced in SQLite, but concurrent process send races have not been stress-tested.
- Toolbar/context-menu `activeTab` grants and `captureVisibleTab` need manual Chrome acceptance; no Firefox/Safari packaging or iframe/shadow-DOM traversal parity is claimed. Pairing requires the parent's live start/poll/confirm integration and genuine QR matrix. DOM navigation and pixel crop were tested directly in Chromium, not presented as live account acceptance.
- Remote Mac tests run real local subprocesses speaking the actual Persona wire shapes, not a live SSH connection or personal Messages account. Remote attachment bytes stay on the Mac as in Persona; no remote file reader is declared. Search initially covers at most the configured days; archive is bounded and old in-place edits outside the remote ROWID feed are not claimed to be reconciled. Local iMessage declares only read, not unsupported search/archive/history.
- GitHub does not declare actions/archive/history. This scope does not implement account-epoch retirement, workflow-run CI analysis or all Persona timeline event types. Request withdrawal is asserted only when both requested-reviewer and team fields are present; missing data is not treated as proof. Parent code must consume triage/settlement and own lifecycle transitions.
- No dependencies were installed in this gap-filling pass. Existing owned dependency declarations and installed tools were reused. Parent packaging must stage imapflow/mailparser/nodemailer and type dependencies. Shared manifest/lockfile/bootstrap changes from other agents were not edited or reverted.
- Actual Persona reference files: `server/internal/connectorwire/{connector,manifest,archive,history,threads,outbound}.go`; `server/internal/channel/{channel,asks,read}.go`; `server/internal/modules/mail/{service,imap_list,imap_message,attachment,send}.go`; `server/internal/modules/github/{inbox,thread}.go`; `server/internal/modules/imessage/{remote,node,changes,persona}.go`; `server/internal/imessagewire/reader.go`; and `browser-extension/{background,popup,annotation-mode}.js`, `lib/{hub-client,qr-render}.js`. MIT notices remain in owned `NOTICE.md` files. The existing typedstream algorithm is adapted code; new APIs use Paseo's Inbox, parent authentication and authorized command ports.
