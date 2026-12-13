import { WebSocketServer } from "ws";
import assert from "node:assert/strict";
import { WSInboundMessageSchema } from "../../../../packages/protocol/src/messages.ts";
import { PersonalMediaRequests } from "../../../../packages/protocol/src/personal-media.ts";
import { createHash } from "node:crypto";
const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
const agent = {
  id: "agent",
  title: "Fixture Agent",
  updatedAt: "2026-12-12T00:00:00Z",
  status: "idle",
  pendingPermissions: [],
};
const operations = {
  "personal-tasks": { query: ["capabilities", "listTodos"], mutate: ["createTodo"] },
  "personal-media": {
    query: ["capabilities", "recordings.get"],
    mutate: ["recordings.sync_create", "recordings.sync_control", "recordings.append"],
  },
};
const recordings = new Map();
const recordingInputs = new Map();
const segments = new Map();

function fixtureResult(p) {
  if (p.operation === "capabilities") return { operations, storage: true };
  if (p.operation === "createTodo") return { id: "todo", title: p.input.title, revision: 1 };
  return [];
}
function personaReply(m, send) {
  const p = m.payload;
  const response = {
    type: m.type.replace(".request", ".response"),
    payload: {
      requestId: p.requestId,
      module: p.module,
      operation: p.operation,
      result: fixtureResult(p),
    },
  };
  if (p.module === "personal-media" && p.operation !== "capabilities") {
    const input = PersonalMediaRequests["personal_media." + p.operation].parse({
      ...p.input,
      ownerId: "fixture-owner",
    });
    if (p.operation === "recordings.sync_create") {
      if (recordingInputs.has(input.id)) assert.deepEqual(input, recordingInputs.get(input.id));
      else {
        recordingInputs.set(input.id, input);
        recordings.set(input.id, { ...input, revision: 1, state: "recording" });
      }
      response.payload.result = recordings.get(input.id);
    } else if (p.operation === "recordings.get") response.payload.result = recordings.get(input.id);
    else if (p.operation === "recordings.sync_control") {
      const row = recordings.get(input.id);
      assert.equal(input.expectedRevision, row.revision);
      row.state = { pause: "paused", resume: "recording", stop: "stopped" }[input.operation];
      row.revision++;
      response.payload.result = row;
    } else if (p.operation === "recordings.append") {
      const row = recordings.get(input.id);
      const bytes = Buffer.from(input.bytesBase64, "base64");
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const id = input.id + ":" + input.segment.sequence;
      if (segments.has(id)) {
        assert.equal(segments.get(id).sha256, sha256);
        response.payload.result = segments.get(id);
      } else {
        assert.equal(row.state, "recording");
        assert.equal(input.expectedRevision, row.revision);
        row.revision++;
        const ack = {
          sequence: input.segment.sequence,
          sha256,
          bytes: bytes.length,
          revision: row.revision,
        };
        segments.set(id, ack);
        response.payload.result = ack;
      }
    }
  }
  if (p.input?.fixture === "wrong") response.payload.operation = "getTodo";
  if (p.input?.fixture === "revoke") {
    send({
      type: "status",
      payload: {
        status: "server_info",
        serverId: "server",
        permissions: [],
        features: { personaParity: true },
      },
    });
  }
  if (p.input?.fixture === "late" || p.input?.fixture === "pending")
    setTimeout(() => send(response), 300);
  else send(response);
}
server.on("listening", () => process.stdout.write(`ws://127.0.0.1:${server.address().port}/ws\n`));
server.on("connection", (socket) => {
  let admitted = false;
  const entries = [];
  const send = (message) =>
    socket.readyState === 1 && socket.send(JSON.stringify({ type: "session", message }));
  socket.on("message", (raw) => {
    const envelope = WSInboundMessageSchema.parse(JSON.parse(raw.toString()));
    if (envelope.type === "hello") {
      assert.equal(envelope.protocolVersion, 1);
      assert.equal(envelope.clientType, "mobile");
      if (envelope.auth?.kind !== "localCredential" || envelope.auth.token !== "fixture-token") {
        socket.send(
          JSON.stringify({
            type: "hello.rejected",
            reason: "invalid_local_credential",
            accepts: ["localCredential"],
          }),
        );
        socket.close(4003);
        return;
      }
      admitted = true;
      send({
        type: "status",
        payload: {
          status: "server_info",
          serverId: "server",
          protocolVersion: 1,
          permissions: ["daemon.read", "daemon.manage", "workspace.read", "workspace.write"],
          features: { personaParity: true },
          capabilities: {
            voice: {
              dictation: { enabled: false, reason: "fixture" },
              voice: { enabled: true, reason: "fixture" },
            },
          },
        },
      });
      return;
    }
    assert.ok(admitted);
    assert.equal(envelope.type, "session");
    const m = envelope.message;
    if (m.type.startsWith("persona.")) {
      personaReply(m, send);
    } else if (m.type === "session.events.set_subscription.request") {
      send({
        type: "session.events.set_subscription.response",
        payload: { requestId: m.requestId, subscriptionId: "events" },
      });
      send({
        type: "agent_permission_request",
        payload: {
          subscriptionId: "events",
          agentId: "agent",
          request: { id: "approval", provider: "claude", name: "tool", kind: "tool" },
        },
      });
    } else if (m.type === "agent_permission_response") {
      assert.equal(m.requestId, "approval");
      assert.ok(["allow", "deny"].includes(m.response.behavior));
      send({
        type: "agent_permission_resolved",
        payload: {
          subscriptionId: "events",
          agentId: "agent",
          requestId: m.requestId,
          resolution: m.response,
        },
      });
    } else if (m.type === "set_voice_mode") {
      send({
        type: "set_voice_mode_response",
        payload: {
          requestId: m.requestId,
          agentId: m.agentId,
          enabled: m.enabled,
          accepted: true,
          error: null,
        },
      });
    } else if (m.type === "fetch_agents_request")
      send({
        type: "fetch_agents_response",
        payload: {
          requestId: m.requestId,
          entries: [{ agent }],
          pageInfo: { hasMore: false, nextCursor: null },
        },
      });
    else if (m.type === "fetch_agent_request")
      send({
        type: "fetch_agent_response",
        payload: { requestId: m.requestId, agent, error: null },
      });
    else if (m.type === "fetch_agent_timeline_request")
      send({
        type: "fetch_agent_timeline_response",
        payload: {
          requestId: m.requestId,
          agentId: "agent",
          agent,
          entries,
          epoch: "fixture",
          window: { nextSeq: entries.length + 1 },
          error: null,
        },
      });
    else if (m.type === "send_agent_message_request") {
      assert.equal(m.agentId, "agent");
      assert.ok(m.messageId);
      entries.push({
        item: { type: "user_message", text: m.text, clientMessageId: m.messageId },
        turnId: m.messageId,
        seqStart: entries.length,
        seqEnd: entries.length,
      });
      entries.push({
        item: {
          type: "assistant_message",
          text: "fixture answer",
          messageId: "answer-" + m.messageId,
        },
        turnId: m.messageId,
        seqStart: entries.length,
        seqEnd: entries.length,
      });
      send({
        type: "send_agent_message_response",
        payload: {
          requestId: m.requestId,
          agentId: m.agentId,
          messageId: m.messageId,
          accepted: true,
          error: null,
        },
      });
    } else if (m.type === "clear_agent_attention")
      send({
        type: "clear_agent_attention_response",
        payload: { requestId: m.requestId, agentId: m.agentId, agents: [agent], error: null },
      });
    else throw new Error("Unexpected fixture request: " + m.type);
  });
});
process.on("SIGTERM", () => {
  for (const socket of server.clients) socket.terminate();
  server.close(() => process.exit(0));
});
