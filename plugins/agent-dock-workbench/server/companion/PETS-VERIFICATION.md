# Companion Pets Verification

> Historical module-level evidence only. The later integration wires `contributePets` and `client.addOverlay` in `index.client.tsx`, and mounts `PluginOverlayHost` at the persistent app root. The former “not yet wired” and “no root-overlay registration” statements below describe the earlier module stage, not the final implementation. Current host integration and acceptance are recorded in `/Users/bytedance/paseo/agent-dock-migration-verification-20261212.md`.

Date: 2026-12-12. Scope: `client/pets.tsx`, `client/web.ts`, pet RPC schemas, the pet store and its tests. No commit, installation, shared daemon restart, host change or client-entrypoint change was performed.

## Implemented

- `PetsPanel`: installed pets, previews, selection, built-in fallback, confirmed deletion, confirmed ZIP import, standalone PNG/WebP preview import, and a six-entry curated remote catalog. ZIP imports and downloads apply the imported pet, as upstream does.
- Web sprite: fixed viewport positioning outside scrolling controls; two-axis pointer dragging; button pointer capture; six-pixel drag threshold; no accidental chat after dragging; cancellation; keyboard movement; host-scoped ratio persistence; viewport clamping; hover/focus status speech; reduced-motion animation support. Sprite rows use the package's frame counts and the upstream idle/wait/running/review/celebrate atlas mapping.
- Native equivalent: React Native Image/Pressable/PanResponder with page-measured drag bounds, accessibility hints and host agent navigation. Native imports use explicitly confirmed absolute paths on the connected daemon machine. No mobile arbitrary-URL opener or nonexistent file-picker API is used.
- `CompanionPetOverlay`: exported root-mountable surface using real `PluginSurfaceProps` and `navigation.openAgent({ agentId, serverId: host.id })`. Without navigation or an adopted main agent it renders nothing.
- Selected assets are version-keyed; old async responses cannot replace a newly selected pet. Assets accept only bounded PNG/WebP data URIs, never HTTP, file, JavaScript or SVG URLs. Decode failures fall back safely. Polling is non-overlapping, mutation-safe and cleaned up on unmount; snapshots refresh every five seconds.

## Download And Storage Policy

The server owns the catalog. Requests supply only a vetted ID and explicit confirmation, never a URL. The sole URL shape is `https://codexpets.net/api/pets/<vetted-id>/download`. Downloads omit credentials, reject redirects, time out after 30 seconds and enforce streamed size, exact expected byte length, SHA-256 and package ID checks. A changed upstream package fails closed until its pin is reviewed again.

ZIP validation enforces a single manifest, safe paths, duplicate-entry rejection, entry/expanded-size limits, PNG/WebP signatures and dimensions, an 8-by-9 atlas, optional validation metadata, and optional package preview paths. Preview images have independent 20 MB and dimension limits. Absolute local imports use bounded regular-file reads with final-component symlink rejection. This is structural image validation, not a full image decoder or ZIP signature/authorship verification. Local packages are not checksum-vetted catalog packages; confirmation is mandatory, and no package code executes.

Metadata remains in `pets.json`; assets in `pets/` are content-versioned with atomic replacement and serialized store mutations. Deletion/replacement prunes obsolete assets. Prior `.asset` storage remains readable. Tests cover filesystem restart, concurrent replacement, preview persistence and cleanup.

## Required Entry And Host Integration

The existing SDK supports these exact registrations:

```tsx
import { contributePets } from "./client/pets.js";

const cleanupPets = contributePets(client);
// Include cleanupPets in the entrypoint's returned cleanup.
```

The helper calls:

```tsx
client.addScreen({ id: "companion-pets", title: "伙伴外观", Component: PetsPanel });
client.addSidebarFooterItem({ id: "companion-pets", title: "伙伴外观", Component: PetsSidebar });
```

The footer opens `openScreen({ screenId: "companion-pets" })`. No `index.client.tsx` edit was made: **the new screen/footer are not yet wired into the plugin entrypoint**.

There is **no root-overlay registration in this checkout's public SDK**. Cross-screen persistence requires a new host-supported per-active-host plugin surface, mounted once outside screen/sidebar lifetimes inside the plugin's RPC/provider boundary. It must provide `theme`, `host`, `layout` and `navigation`, and render the exported `CompanionPetOverlay`. Do not mount it independently from every sidebar item, or import private host modules. When that root surface is added, suppress the picker-local floating sprite to avoid duplicating it.

Until then, the new picker has a working floating sprite only while its screen is mounted. This is a web/app viewport companion, not an OS-wide desktop window. Native positioning lasts for the mounted page; only the web position is persisted. Speech reflects companion task status, not upstream's entire transient notification queue. Separate mounted surfaces see pet changes within the polling interval. Complete host-app navigation parity has not been claimed.

## Executed Evidence

From `plugins/`:

```sh
PASEO_PETS_LIVE=1 PASEO_PETS_BROWSER=1 ../node_modules/.bin/vitest run agent-dock-workbench/server/companion --maxWorkers=1
../node_modules/.bin/tsgo -p agent-dock-workbench/server/companion/tsconfig.json --noEmit
```

- **70 tests passed, 11 files, no skips.** This includes real Chromium pointer capture, drag/click separation, hover, keyboard navigation, reload persistence and resize checks; DOM file-input/confirmation/error/race tests; native component tests; and real filesystem store/handler tests.
- The live test downloaded pinned `pixel-coder` through the actual `PetStore.download` implementation, verified bytes/hash/package ID, selected it, restored from disk, retrieved the sprite and deleted all assets. The other catalog pins were retrieved and checked during preparation, but only this one was exercised by the final live integration test.
- Type checking passed, including new web/native clients and browser tests. Strict `oxlint --deny-warnings` passed for the owned pet client/server/schema/test files without suppressions. `oxfmt` formatted the owned files.
- Isolated esbuild bundles passed for the pet client (browser) and pet store (Node), with external packages. This is not a complete installed-plugin or production-host build.
- Native tests use React test renderer with mocked native primitives; no simulator/device acceptance was run. Its standard deprecation warning remains visible. Browser tests exercise the real floating component in an isolated harness, not the unmodified Paseo host.

Live/browser tests are opt-in for normal offline test runs. No production configuration, pet storage or running conversations were changed.
