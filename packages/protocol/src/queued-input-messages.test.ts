import { describe, expect, it } from "vitest";
import {
  QueuedInputEnqueueRequestSchema,
  QueuedInputEnqueueResponseSchema,
  QueuedInputInboundSchema,
  QueuedInputOutboundSchema,
  QueuedInputSteerRequestSchema,
  QueuedInputSteerResponseSchema,
} from "./queued-input-messages.js";

describe("R3 queued input protocol", () => {
  it("round-trips a dotted enqueue request and public response", () => {
    const request = QueuedInputInboundSchema.parse({
      type: "agent.queuedInput.enqueue.request",
      requestId: "req-1",
      agentId: "agent-1",
      inputId: "input-1",
      prompt: "frozen input",
      resources: { selectedMcpServerIds: ["mcp-1"], selectedSkillIds: ["skill-1"] },
    });
    expect(request.type).toBe("agent.queuedInput.enqueue.request");
    expect(QueuedInputEnqueueRequestSchema.safeParse(request).success).toBe(true);

    const response = QueuedInputOutboundSchema.parse({
      type: "agent.queuedInput.enqueue.response",
      payload: {
        requestId: "req-1",
        agentId: "agent-1",
        record: {
          inputId: "input-1",
          agentId: "agent-1",
          revision: 1,
          status: "queued",
          prompt: "frozen input",
          resources: { selectedMcpServerIds: ["mcp-1"], selectedSkillIds: ["skill-1"] },
        },
      },
    });
    expect(QueuedInputEnqueueResponseSchema.safeParse(response).success).toBe(true);
    // The public projection must not accept private origin/actor/options bytes.
    expect(
      QueuedInputEnqueueResponseSchema.safeParse({
        ...response,
        payload: {
          ...response.payload,
          record: { ...response.payload.record, options: { secret: 1 } },
        },
      }).success,
    ).toBe(false);
  });

  it("validates the exact expected-turn steer fence", () => {
    const request = QueuedInputSteerRequestSchema.parse({
      type: "agent.queuedInput.steer.request",
      requestId: "req-2",
      agentId: "agent-1",
      expectedTurnId: "turn-1",
      prompt: "steer now",
    });
    expect(request.expectedTurnId).toBe("turn-1");
    const response = QueuedInputSteerResponseSchema.parse({
      type: "agent.queuedInput.steer.response",
      payload: {
        requestId: "req-2",
        agentId: "agent-1",
        expectedTurnId: "turn-1",
        status: "accepted",
      },
    });
    expect(response.payload.status).toBe("accepted");
  });
});
