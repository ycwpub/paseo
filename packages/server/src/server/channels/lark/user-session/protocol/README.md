# Personal Feishu protocol adapter

Based on local AgentDock `apps/server/src/lark-avatar/protocol/`, copyright 2026 AgentDock contributors. Source and corresponding regression tests are used under the accompanying MIT LICENSE.

Paseo changes: persisted send request IDs in the message CID and gateway envelope; paginated overlap backfill without dropping busy chats. Account management, task persistence, Agent execution and review UI are independently implemented by Paseo in the parent feature directory. This adapter does not use application OAuth or require an AgentDock daemon.

`lark.proto` and LICENSE must accompany compiled code. Source protocol behavior and loopback tests do not prove live Feishu availability.
