import { describe, expect, it } from "vitest";
import { QueuedInputRpcClient } from "./queued-input-rpc-client.js";
import type { FeatureRpcRequest } from "./daemon-resource-rpc-client.js";

// NOTE: the DaemonClient transport-level harness is intentionally not re-run here.
// Importing DaemonClient pulls the generated ws-outbound AOT validator, which
// currently hits a pre-existing vitest/zod dual-package hazard
// (`Cannot read properties of undefined (reading '_zod')`) that also fails the
// existing confirmed-recovery-rpc-client.test.ts in this environment. The
// QueuedInputRpcClient is exercised as a pure unit over the FeatureRpcRequest
// seam, and the DaemonClient wiring is covered by typecheck + the mirrored
// ConfirmedRecoveryRpcClient pattern.

const projection = (overrides: Record<string, unknown> = {}) => ({
  inputId: "input",
  agentId: "a",
  revision: 1,
  status: "queued",
  prompt: "hi",
  resources: { selectedMcpServerIds: [], selectedSkillIds: [] },
  ...overrides,
});

function client(
  respond: (request: Parameters<FeatureRpcRequest>[0]) => Promise<unknown>,
  options: { supported?: boolean } = {},
) {
  const sent: Parameters<FeatureRpcRequest>[0][] = [];
  const rpc = new QueuedInputRpcClient(
    async (request) => {
      sent.push(request);
      return respond(request);
    },
    () => options.supported ?? true,
  );
  return { rpc, sent };
}

describe("QueuedInputRpcClient", () => {
  it("gates every operation on the optional capability and emits nothing when unsupported", async () => {
    const { rpc, sent } = client(async () => ({}), { supported: false });
    await expect(rpc.list("a")).rejects.toThrow("daemonQueuedInput");
    await expect(rpc.get("a", "input")).rejects.toThrow("daemonQueuedInput");
    await expect(
      rpc.enqueue("a", {
        inputId: "input",
        prompt: "hi",
        resources: { selectedMcpServerIds: [], selectedSkillIds: [] },
      }),
    ).rejects.toThrow("daemonQueuedInput");
    expect(sent).toEqual([]);
  });

  it("enqueues with a stable input id and frozen resources", async () => {
    const { rpc, sent } = client(async () => ({
      requestId: "r1",
      agentId: "a",
      record: projection(),
    }));
    await expect(
      rpc.enqueue(
        "a",
        {
          inputId: "msg_1",
          prompt: "hi",
          resources: { selectedMcpServerIds: ["mcp"], selectedSkillIds: ["skill"] },
        },
        { requestId: "r1" },
      ),
    ).resolves.toMatchObject({ record: projection() });
    expect(sent[0]).toMatchObject({
      message: {
        type: "agent.queuedInput.enqueue.request",
        inputId: "msg_1",
        prompt: "hi",
        resources: { selectedMcpServerIds: ["mcp"], selectedSkillIds: ["skill"] },
      },
      responseType: "agent.queuedInput.enqueue.response",
    });
  });

  it("normalizes a list response and rejects a mismatched request or agent id", async () => {
    const ok = client(async () => ({
      requestId: "r1",
      agentId: "a",
      records: [projection()],
    }));
    await expect(ok.rpc.list("a", { requestId: "r1" })).resolves.toEqual({
      requestId: "r1",
      agentId: "a",
      records: [projection()],
    });

    const mismatched = client(async () => ({
      requestId: "other",
      agentId: "other",
      record: null,
    }));
    await expect(mismatched.rpc.get("a", "input", { requestId: "r1" })).rejects.toThrow(
      "Queued input response correlation mismatch",
    );
  });

  it("forwards edit, reorder, delete, and steer through the typed rpc", async () => {
    const { rpc, sent } = client(async (request) => {
      switch (request.message.type) {
        case "agent.queuedInput.edit.request":
          return {
            requestId: request.requestId,
            agentId: "a",
            record: projection({ revision: 3, prompt: "edited" }),
          };
        case "agent.queuedInput.reorder.request":
          return { requestId: request.requestId, agentId: "a" };
        case "agent.queuedInput.delete.request":
          return { requestId: request.requestId, agentId: "a", record: null };
        case "agent.queuedInput.steer.request":
          return {
            requestId: request.requestId,
            agentId: "a",
            expectedTurnId: "turn-1",
            status: "accepted",
          };
        default:
          throw new Error(`unexpected ${request.message.type}`);
      }
    });

    await expect(
      rpc.edit("a", "input", 2, { prompt: "edited" }, { requestId: "edit" }),
    ).resolves.toMatchObject({ record: { revision: 3, prompt: "edited" } });
    await expect(
      rpc.reorder("a", [{ inputId: "input", revision: 3 }], { requestId: "reorder" }),
    ).resolves.toEqual({ requestId: "reorder", agentId: "a" });
    await expect(
      rpc.remove("a", "input", 3, "deleted", { requestId: "delete" }),
    ).resolves.toMatchObject({
      record: null,
    });
    await expect(rpc.steer("a", "turn-1", "continue", { requestId: "steer" })).resolves.toEqual({
      requestId: "steer",
      agentId: "a",
      expectedTurnId: "turn-1",
      status: "accepted",
    });

    expect(sent.map((request) => request.message.type)).toEqual([
      "agent.queuedInput.edit.request",
      "agent.queuedInput.reorder.request",
      "agent.queuedInput.delete.request",
      "agent.queuedInput.steer.request",
    ]);
  });

  it("reconciles by the same input id without generating a new id", async () => {
    const { rpc, sent } = client(async () => ({
      requestId: "r1",
      agentId: "a",
      record: projection(),
    }));
    await expect(rpc.reconcile("a", "msg_1", { requestId: "r1" })).resolves.toMatchObject({
      record: projection(),
    });
    expect(sent[0]).toMatchObject({
      message: { type: "agent.queuedInput.reconcile.request", inputId: "msg_1" },
      responseType: "agent.queuedInput.reconcile.response",
    });
  });
});
