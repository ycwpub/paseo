# Native Notifications Migration

## Implemented

`contributeNotifications(server)` handles native turn/permission events, fetches the matching completed turn's summary, and registers typed configuration/manual/test/presence RPCs and subscriptions. The engine implements duration/scope filters, semantic cooldown, same-Agent batches, remote-away gating and urgent/ask bypass. Eight webhook presets have protocol-specific bodies, HMAC signing, bounded response reads, timeouts and receipts. Local command delivery uses argv without a shell and requires a private host-side command fingerprint confirmation. Secrets are redacted in public snapshots.

`client/notifications.tsx` exports `startNotificationPresence(report, options?)` and `contributeNotificationPresence(client)`. Each registration gets an independent identity, reports every 10 seconds, requires BOTH visible document and actual window focus on web, follows AppState on native, handles blur/pagehide, and releases its identity on cleanup. Ordered reports prevent an older focused heartbeat from following a release. The panel uses the same helper as a standalone fallback.

Root registers presence for the plugin's lifetime and supplies `server.native` to the notification engine. Native Lark is a separate bot-authenticated delivery channel, not a webhook preset. It uses existing handover bindings, selected native bot credentials, owner/explicit fallback, original-source-chat suppression, source badges and validated operator mentions. The official SDK uses bounded requests and stable delivery UUIDs. Durable receipts distinguish explicit rejection (fallback allowed) from unknown acknowledgement (never blindly replayed).

## Upstream Audit

Reference: `/Users/bytedance/paseo/agent-dock` (local read-only snapshot).

| Actual upstream implementation                                                                                               | Native migration                                                                                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server/src/notifications/config.ts` rules, scope, anti-spam, presets and secret preservation                           | Implemented with native typed configuration and host-side command trust                                                                                                    |
| `apps/server/src/notifications/service.ts` turn outcomes, summary, manual notifications, coalescing, cooldown and presence   | Implemented through native hooks and the notification engine                                                                                                               |
| `apps/server/src/notifications/delivery.ts` eight webhook protocols and local command                                        | Implemented; native command is argv-only rather than an unrestricted shell                                                                                                 |
| `apps/web/src/useNotificationCenter.ts` app-root presence, document visibility/focus and notification navigation             | Root registers lifetime presence. Navigation delegates to existing Paseo native notifications                                                                              |
| `delivery.ts` native Lark bot/handover target, mention/source badge and fallback routing                                     | Implemented through the typed host bridge and native channel adapters; independent of generic webhook delivery                                                             |
| `apps/web/src/notifications-local.ts` browser sound, unread counts/title alerts, Electron badges and Service Worker handling | Native Paseo handles OS delivery/navigation; browser unread/title/sound/volume/theme preferences and cross-tab synchronization are integrated in app notification settings |

## Host Integration

`client.rpc` routes through the installed plugin's host; presence identities are never shared across hosts. Lark dispatch uses the same remote-away gate as webhooks/commands, with urgent/ask bypass, and supports the typed `notifications.test` Lark channel. Native adapters resolve bot and handover identity inside the host. Recovery cards share that delivery authority and use authenticated callbacks to `recovery.decide`. No extra bot listener, ingress or root startup-sequence edit is introduced. Native OS receipts confirm Paseo acceptance, not visual delivery on a desktop or phone.

## Verification

See `../recovery/NATIVE-RECOVERY-NOTIFICATIONS-VERIFICATION.md`. Webhook receivers are loopback only; commands and native receipts use isolated real files. Native Lark SDK requests and platform writes are mocked. Tests cover remote-away gating, fallback targets, native application-owner lookup, badges/mentions, source suppression, rejected/uncertain delivery, revoked callback authority, repeated card updates and cleanup. No real external delivery was performed.
