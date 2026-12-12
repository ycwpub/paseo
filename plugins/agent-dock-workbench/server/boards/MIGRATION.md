# Native Boards Migration

## Exports

- `server/boards/index.ts`: `contributeBoards(server): () => void`, `registerBoardsTaskAdapter(paseo, adapter): () => void`, `BoardsService`.
- `client/boards.tsx`: `BoardsPanel(props: PluginScreenProps)`.
- `shared/boards.ts`: typed schemas plus `boards.list`, `boards.get`, `boards.create`, `boards.mutate`, `boards.import`, `boards.export`, `boards.ask`, `boards.watch`.

## Implemented

Status/blank/project templates, multiple boards, default selection, archive/restore/delete protection, ordered columns and cards, task/session/note cards, live native Agent and companion-task hydration, rules and source/provider/state/cwd/text/pinned filters, manual overrides, ordered bulk moves, tags/user/Agent notes, explicit drop actions, durable revision events and mutation deduplication, template import/export, native Agent instruction dispatch, and Chinese native panels.

Storage uses `workbenchDirectory(server)` and `DurableStore`, not checkout-local files. Companion tasks are read from the same scoped `companion.json`; no separate runtime is created. The companion owner must register its EXISTING `CompanionService` with `registerBoardsTaskAdapter(paseo, service)` for confirmed `start_plan` actions. Archive protects the active main Agent.

## Boundaries

- `prompt_kitten` is declared upstream but `apps/server/src/boards/service.ts:maybeRunDropAction` implements only start-plan and archive-session. The migrated service gives an explicit warning instead of claiming it ran.
- The web panel implements interactive card dragging within/across columns, ordered multi-selection dragging, and column reorder in both directions. It validates the originating panel's drag token, board ID and revision, rejects busy/stale/canceled/external drops, and never executes drop actions implicitly. Native platforms retain selection/move/reorder buttons. The browser DOM tests exercise the actual panel handlers, not only a mutation helper.
- Upstream also implements touch/keyboard drag sensors, drag previews, magnetic Kitten context docking, and sidebar-session dragging (`apps/web/src/board/BoardWorkspace.tsx:480-627`). Native buttons and explicit selected-card `boards.ask` cover those commands but do not reproduce those gestures, animations, or drawer/popover styling. Touch drag and visual end-to-end browser acceptance remain unverified.
- `boards.ask` targets a real, explicitly supplied Paseo Agent ID. It does not introduce a new coordinator runtime or assume an unclaimed main Agent.
- Existing upstream SQLite databases are not automatically imported. Versioned board templates are the supported transfer format.
- Real end-user panel interaction and live provider execution remain host-level acceptance work; this module does not claim that TypeScript or service tests prove them.

## Verification

See `VERIFICATION.md` for reproducible checks and current evidence.

## Upstream Audit

Reference: the local read-only AgentDock snapshot at `/Users/bytedance/paseo/agent-dock`, not declarations alone.

| Upstream implementation                                                                                                     | Native migration                                                                              |
| --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `apps/server/src/boards/service.ts` CRUD, bulk move, template transfer, rules, manual override, tags/notes, revision events | Implemented in `service.ts`, `rules.ts`, and typed RPC handlers                               |
| `service.ts:815-829` start-plan/archive-session drop actions                                                                | Implemented through an explicit confirmed intent and existing native task/Agent adapters      |
| `service.ts:1006-1057` selected-card context dispatch                                                                       | Implemented by `boards.ask` with an explicit real Paseo Agent target; no parallel coordinator |
| `apps/web/src/board/BoardWorkspace.tsx:532-610` card/column drag                                                            | Implemented for web using native DOM events; native move buttons retained                     |
| `packages/storage` SQLite state and legacy-column migration                                                                 | Not imported automatically; versioned templates are the transfer contract                     |

## Exact Root Request

Keep the existing companion service and register it once with `registerBoardsTaskAdapter(paseo, service)` using the same ready API and daemon data scope. For upstream sidebar-session dragging, the root must supply a typed, host-scoped session drag source and target contract; `PluginScreenProps` currently provides navigation but no sidebar drag payload. Do not accept arbitrary external `DataTransfer` JSON as authorization. No root changes were made here.
