import { expect, it } from "vitest";
import { SessionInboundMessageSchema, SessionOutboundMessageSchema } from "./messages.js";
import { RecoveryInboundSchema, RecoveryOutboundSchema } from "./confirmed-recovery-messages.js";

it("registers exact read-only reconciliation and targeted wait cancellation", () => {
  const reconcile = {
    type: "agent.recovery.reconcile.request",
    requestId: "r",
    agentId: "a",
    actionId: "existing-operation",
  };
  expect(SessionInboundMessageSchema.parse(reconcile)).toEqual(reconcile);
  expect(RecoveryInboundSchema.parse(reconcile)).toEqual(reconcile);
  const cancel = {
    type: "agent.recovery.wait.cancel.request",
    requestId: "cancel",
    waitRequestId: "r",
    agentId: "a",
    actionId: "existing-operation",
  };
  expect(SessionInboundMessageSchema.parse(cancel)).toEqual(cancel);
  expect(RecoveryInboundSchema.parse(cancel)).toEqual(cancel);
  expect(RecoveryInboundSchema.safeParse({ ...reconcile, originalInput: "secret" }).success).toBe(
    false,
  );
  expect(RecoveryInboundSchema.safeParse({ ...cancel, actor: "spoof" }).success).toBe(false);
});

it.each(["list", "get", "models", "confirm", "wait"])(
  "registers recovery %s and rejects invalid input",
  (operation) => {
    const request = {
      type: `agent.recovery.${operation}.request`,
      requestId: "r",
      agentId: "a",
      ...(["get", "confirm", "wait"].includes(operation) ? { actionId: "op" } : {}),
    };
    expect(SessionInboundMessageSchema.parse(request)).toMatchObject(request);
    expect(SessionInboundMessageSchema.safeParse({ ...request, agentId: "" }).success).toBe(false);
    expect(RecoveryInboundSchema.safeParse({ ...request, binding: {} }).success).toBe(false);
  },
);

it("keeps old response payloads compatible and exposes separate durable restoration", () => {
  const old = {
    type: "agent.recovery.get.response",
    payload: { requestId: "r", agentId: "a", action: null },
  };
  expect(RecoveryOutboundSchema.parse(old)).toEqual(old);
  const waiting = {
    type: "agent.recovery.wait.response",
    payload: {
      requestId: "r",
      agentId: "a",
      action: null,
      operationId: "op",
      restoration: { status: "pending" },
      waitOutcome: "timed_out",
    },
  };
  expect(SessionOutboundMessageSchema.parse(waiting)).toEqual(waiting);
  expect(
    RecoveryOutboundSchema.safeParse({
      ...waiting,
      payload: { ...waiting.payload, originalInput: "secret" },
    }).success,
  ).toBe(false);
  expect(
    RecoveryInboundSchema.safeParse({
      type: "agent.recovery.wait.request",
      requestId: "r",
      agentId: "a",
      actionId: "op",
      timeoutMs: 30_001,
    }).success,
  ).toBe(false);
});
