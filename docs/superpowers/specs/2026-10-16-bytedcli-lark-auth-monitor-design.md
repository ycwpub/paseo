# bytedcli Lark Auth Monitor Design

## Goal

When `bytedcli` is installed on a Paseo Host, check whether its default Lark user identity is logged
in. If it is not, start `bytedcli lark auth login` in non-blocking JSON mode and show the connected
Paseo App an authorization dialog with a clickable URL. Recheck on App connection and every 24
hours.

## Server Boundary

The daemon owns executable discovery, command execution, status parsing, and the pending device
completion token. The App never receives or persists a completion token, access token, refresh
token, or raw command output.

The daemon:

1. resolves `bytedcli` from the Host executable search path;
2. returns `not_installed` without an error when no executable exists;
3. runs `bytedcli lark auth status --json` with auto-upgrade disabled;
4. treats a user identity with `available=true` as logged in, including `needs_refresh`, because
   bytedcli refreshes it on the next user API request;
5. starts `bytedcli lark auth login --no-wait --json` when authorization is needed;
6. extracts an HTTP(S) authorization URL and keeps the completion token in daemon memory only;
7. completes the pending challenge with `bytedcli lark auth login --device-code <token> --json`,
   then reruns status when the user clicks “已授权，校验”.

The command environment removes `LARKSUITE_CLI_USER_ACCESS_TOKEN`, disables bytedcli auto-upgrade,
and uses bounded timeouts and buffers. Logs contain state and error category only.

## Protocol

Three optional RPCs are capability-gated by `server_info.features.bytedcliLarkAuth`:

- `daemon.bytedcli_lark_auth.status.request/response`
- `daemon.bytedcli_lark_auth.start.request/response`
- `daemon.bytedcli_lark_auth.verify.request/response`

Responses expose only installation state, login state, a user-facing message, optional username,
and an authorization URL from the start operation.

## App Behavior

The global permission authorization monitor checks each connected Host immediately and every 24
hours. Missing bytedcli is silent. A logged-in status clears a stale notice. A Host that needs
authorization starts a challenge and displays a modal matching existing Lark permission dialogs:

- selectable explanation and authorization URL;
- “打开授权链接”;
- “生成新的授权链接”;
- “已授权，校验”;
- “稍后处理”.

Generating a new link replaces the daemon's previous in-memory challenge. The dialog stays visible
on start or verify failure and shows the safe error message.

## Verification

Tests cover executable absence, status parsing, `needs_refresh`, challenge URL extraction, token
redaction, command argv/environment, challenge replacement, verification, protocol routing, Client
RPCs, initial/daily App checks, external URL opening, link regeneration, and post-authorization
dismissal.
