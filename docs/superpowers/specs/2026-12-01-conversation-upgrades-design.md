# Conversation upgrades

Authorized scope: the two diagnosed issues and all nine migration proposals from the conversation.

Use feature-owned modules and thin registration in existing extension entry points. Reuse agent
permission requests, browser annotations, Profiles, timeline events and Lark bot configuration.
Do not copy the reference projects' engines or implicit environment identity fallback.

1. Fix bytedcli Lark login with recommended scopes, recognize verification_url, preserve pending
   authorization and distinguish a status-check error from expired authorization.
2. Bind history lookup and the generated Skill to the receiving bot and current turn. Local
   substitute relay keeps the original bot and topic identity. Include bot replies in topic
   context, expose history failure in the prompt, and support bounded index, full message and
   attachment reads through one deterministic CLI entry.
3. Mirror pending agent questions and permission requests into Lark cards. Correlate callbacks
   with bot, chat, user, request and unpredictable nonce; expire and consume once.
4. Implement CardKit streaming with ordered updates, finalization and legacy card fallback.
5. Preview PDF and Office attachments locally. Serve only authorized files; Office conversion
   uses a discovered local converter, with an explicit unavailable state.
6. Use stable UUIDs for outgoing Lark delivery retries; retain receipts and make deletion versus
   send completion deterministic.
7. Display the current wait reason and time spent in that reason, clearing state at completion.
8. Persist usage attribution by agent/session/bot/user and enforce invocation-count limits
   atomically, with observable rejection and no token-budget approximation.
9. Send selected local HTML preview elements to the composer using existing browser annotation
   conventions; bind events to the preview document and reject forged or stale messages.
10. Add fixed and remember-last assistant defaults using existing Profile selection and storage.
11. Isolate SDK logging so authorization headers and request payloads never enter daemon logs.

Acceptance: directed capability regressions, server/app type checks and production build; local
runtime checks for the implemented surfaces. Real external Lark/OAuth outcomes are recorded
separately from mocks; a human OAuth grant cannot be inferred from a generated link.
