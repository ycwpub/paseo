import { expect, test } from "vitest";
import { asInternals } from "../../test-utils/class-mocks.js";
import type { LarkChannelTransport } from "./lark-channel-transport.js";
import type { LarkDeliveryService } from "./lark-delivery-service.js";
import type { LarkCommandDeliveryBindings } from "./lark-command-delivery-bindings.js";
import { commandQualityFixture } from "./lark-command-quality-fixture.js";

test.each(["pause", "delete", "config-delete"] as const)(
  "Q2 %s during first final fragment retains receipt and stops later output",
  async (operation) => {
    let unblock = () => {};
    const gate = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    const h = await commandQualityFixture({ send: async () => gate });
    try {
      const config = await h.create("Answer only");
      const running = h.service.handleIncomingEvent(
        h.botId,
        h.incoming("source", `respond with exactly: ${"x".repeat(6200)}`),
      );
      await expect.poll(() => h.sends.length).toBe(1);
      const execution = h.service.commandTasks.store.listExecutions()[0]!;
      expect(execution.status).toBe("running");
      expect(h.manager.getAgent(execution.agentId!)?.lifecycle).toBe("idle");
      if (operation === "config-delete") await h.service.commandTasks.delete(config.id);
      else
        await h.service.commandTasks.mutateExecutions(operation, {
          configId: config.id,
          executionIds: [execution.id],
        });
      const transport = asInternals<{ transport: LarkChannelTransport }>(h.service).transport;
      if (operation !== "delete") {
        await expect
          .poll(() => h.service.commandTasks.store.getExecution(execution.id)?.identityDelivery)
          .toMatchObject({ status: "unknown", requestId: h.sends[0]!.uuid });
      }
      unblock();
      await running;
      const deliveries = asInternals<{ deliveries: LarkDeliveryService }>(
        transport.conversation,
      ).deliveries;
      await expect
        .poll(() => asInternals<{ sending: Map<string, unknown> }>(deliveries).sending.size)
        .toBe(0);
      await expect
        .poll(
          () =>
            h.service.commandTasks.store.getExecution(execution.id)?.identityDelivery?.status ??
            (operation === "delete" ? "deleted" : null),
        )
        .toBe(operation === "delete" ? "deleted" : "unknown");
      expect(h.sends).toHaveLength(1);
      expect(h.deleted).toEqual([]);
      expect(transport.listAnswerEvaluations()).toHaveLength(1);
      expect(transport.listAnswerEvaluations()[0]?.policySnapshot.larkEvaluationCard).toMatchObject(
        { status: "unknown", messageId: null },
      );
      expect(transport.conversation.listVoiceSummaries()).toEqual([]);
      expect(asInternals<{ invocations: Map<string, unknown> }>(transport).invocations.size).toBe(
        0,
      );
      const bindings = asInternals<{ commandDeliveryBindings: LarkCommandDeliveryBindings }>(
        h.service,
      ).commandDeliveryBindings;
      expect(asInternals<{ bindings: Map<string, unknown> }>(bindings).bindings.size).toBe(0);
      expect([
        ...asInternals<{ receipts: Map<string, unknown> }>(deliveries).receipts.values(),
      ]).toEqual([
        expect.objectContaining({ status: "sent", messageId: "sent-1", uuid: h.sends[0]!.uuid }),
      ]);
      if (operation !== "delete")
        expect(
          h.service.commandTasks.store.getExecution(execution.id)?.identityDelivery,
        ).toMatchObject({ status: "unknown", requestId: h.sends[0]!.uuid });
    } finally {
      unblock();
      await h.close();
    }
  },
);
