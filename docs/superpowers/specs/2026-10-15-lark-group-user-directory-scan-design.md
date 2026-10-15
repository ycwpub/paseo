# Lark Group User Directory Scan Design

## Goal

Add a read-only “扫描群内用户” action to the Lark local directory. A user selects one group known
to the selected bot and a lookback period of up to seven days. Paseo reads group history with the
bot application identity, extracts human senders, deduplicates them by `ou_` Open ID, and writes
their Open ID and sender name into the bot-scoped local directory.

## Security Boundaries

- The scan calls only the bot-identity `listChatMessages` API.
- It never falls back to a user access token.
- It never calls Contact user lookup or search APIs.
- It does not modify the bot capability registry, requested scopes, or Lark application contact
  visibility range.
- It never calls `sendText`, reply, create-chat, add-member, or any other write API.
- The selected group must already be present in Paseo's local bot-scoped group directory. The bot
  must be in the group for history reading to succeed.
- Only sender records with `sender_type=user` and an `ou_` Open ID are stored. Bot/app senders and
  malformed IDs are ignored.

## Data Flow

The request contains `appId`, `chatId`, and `lookbackMinutes` between 1 and 10,080. The server
resolves the configured bot by App ID, calls `listChatMessages` with `start_time` and full
pagination, normalizes messages, and filters the returned events to the requested window.

The collector keeps one entry per Open ID and prefers the newest non-empty sender name. The directory
store uses its existing upsert operation, preserving any email and first-message evidence already
stored for that contact. The response includes the scanned message count, the saved users, updated
channel status, and an error field.

## User Interface

The contact-directory page shows the scan only when the daemon advertises
`larkDirectoryGroupUserScan`. It reuses the currently selected bot, offers only groups from that
bot's local directory, defaults the time range to seven days, and allows one to seven days. A
successful scan immediately refreshes the contact list and shows message/user counts.

The reminder editor uses only the local directory picker for reminder recipients. It no longer
offers email lookup from that form. Existing reminder Open IDs stay visible and removable.

## Compatibility and Verification

The new RPC and feature flag are optional so old clients and daemons remain compatible. Tests cover
schema bounds, bot-only API usage, sender filtering/deduplication, local persistence, session/client
routing, UI range validation, capability gating, and reminder local-only selection.
