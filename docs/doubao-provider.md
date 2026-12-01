# Doubao CLI provider

Paseo includes a direct native provider named `doubao`. Install and authenticate the Doubao CLI
on a macOS or Linux daemon host first. Windows hosts are currently unsupported because cancellation
requires POSIX process-group ownership. The adapter was verified against CLI 2.37.2 on macOS.

```bash
paseo run --provider doubao --cwd /path/to/project "Read the README and summarize it"
```

Models and effort levels come from `doubao model list --json`; no model IDs are hardcoded.
Provider settings accept command/environment overrides, including an absolute CLI path:

```json
{
  "providers": {
    "doubao": {
      "command": ["/absolute/path/to/doubao"]
    }
  }
}
```

Each foreground turn invokes `doubao -C <cwd> [--resume <native-id>] -p - --output-format
stream-json --permission-mode ask_risky`, with the prompt supplied through stdin backed by a
private temporary regular file (mode 0600), removed after the invocation closes. Node's default
socket-backed stdin is rejected by the native CLI. Native sessions
remain owned by Doubao. Paseo close/interrupt releases only its own invocation and does not delete
the native session or stop the shared Doubao service. Turns have a 15-minute deadline; model/list/
export operations have a 60-second deadline, allowing for the native shared-service connection
timeout (30 seconds) and one recovery attempt. Stdout is capped at 16 MiB and stderr at 32 KiB.
An explicit shared-service connection failure (`service_unavailable:`) may be retried once within
the original deadline, only if the invocation produced no native output. Turns that have received
any native frame are never replayed.

| Capability                                                 | Behavior                                                                                  |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Text streaming                                             | Native deltas, with completed snapshots reconciled by native message ID                   |
| Tool display                                               | Tool-use/result pairs retain native call IDs; Read/Bash/Edit/Write get structured details |
| Model/effort selection                                     | Dynamic native catalog, applied on the next turn                                          |
| Resume                                                     | Durable native numeric session ID                                                         |
| List/import                                                | Up to 100 native list entries; entries without cwd are excluded; optional cwd filter      |
| Imported history                                           | Native `--export` query/response pairs only; no historical tool or reasoning data         |
| Approvals                                                  | Unsupported; `interaction_required` is surfaced as a failed turn                          |
| MCP/Paseo tool injection                                   | Unsupported; explicit configuration is rejected                                           |
| Project managed execution / enabled tool auditing          | Unsupported; rejected before launch; inactive daemon audit bridges are accepted           |
| Hooks, rewind, structured output, images, reasoning stream | Unsupported                                                                               |
| System instructions                                        | User-level preamble on each prompt, not a native system/developer field                   |

The only mode is `ask_risky`. Doubao performs its native risk checks, but the stream-json interface
does not provide bidirectional permission responses. Paseo never selects a permission bypass mode.
If the native CLI asks for human interaction, use Doubao directly to resolve it.

The CLI may inherit its own extensions, skills, tool policy and authenticated service configuration.
Paseo cannot audit or constrain those native tools through this transport. Provider options are an
empty strict schema; unsupported configuration fails instead of silently disappearing.

The daemon supplies a tool audit bridge even when tool auditing is disabled. Doubao reads the
authoritative daemon/Project policies before creation/resume and every turn; enabled policies or
unverifiable bridge contexts fail before CLI launch.

`systemPrompt` and daemon instructions are wrapped in `<paseo_instructions>` in the user prompt
on every turn. They have user-message priority and are stored in Doubao's native history. Paseo's
live user echo contains only the submitted prompt.

Native snapshots can collapse commentary emitted before a tool call. The live timeline retains
that commentary and avoids duplicating the final suffix. Exported history follows Doubao's
canonical query/response text, so it can contain less commentary than the live timeline.

The list API is bounded and the CLI's native ordering is preserved before local sorting/filtering.
It is not an exhaustive cross-device session crawler. Sessions without local cwd are excluded.
Workspace filtering compares filesystem paths after resolving symlinks, including macOS
`/var` and `/private/var` aliases.

Verification:

```bash
cd packages/server
npx vitest run src/server/agent/providers/doubao/agent.test.ts \
  src/server/agent/providers/doubao/protocol.test.ts \
  src/server/agent/providers/doubao/process.test.ts --maxWorkers=1 --bail=1
RUN_DOUBAO_REAL_E2E=1 npx vitest run \
  src/server/agent/providers/doubao/agent.real.e2e.test.ts \
  src/server/daemon-e2e/doubao-provider.real.e2e.test.ts --maxWorkers=1 --bail=1
```
