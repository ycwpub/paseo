import { expect, test } from "vitest";
import { asInternals } from "../../test-utils/class-mocks.js";
import type { LarkChannelTransport } from "./lark-channel-transport.js";
import { commandQualityFixture } from "./lark-command-quality-fixture.js";

test.each(["event", "pending"] as const)(
  "Q1 native permission %s reaches human and approval resumes",
  async (source) => {
    let failFirst = source === "pending";
    const h = await commandQualityFixture({
      send: async (input) => {
        if (input.msgType === "interactive" && failFirst) {
          failFirst = false;
          throw new Error("External adapter temporarily unavailable");
        }
      },
    });
    try {
      await h.create("rm -f permission.txt; respond with exactly: approved");
      const running = h.service.handleIncomingEvent(
        h.botId,
        h.incoming("source", "rm -f permission.txt; respond with exactly: approved"),
      );
      await expect.poll(() => h.created.length).toBe(1);
      const agentId = h.created[0]!;
      await expect.poll(() => h.manager.getPendingPermissions(agentId).length).toBe(1);
      if (source === "pending") {
        const transport = asInternals<{ transport: LarkChannelTransport }>(h.service).transport;
        await transport.conversation.publishPending(agentId);
      }
      await expect
        .poll(() => h.sends.filter((s) => s.msgType === "interactive").length)
        .toBeGreaterThan(0);
      expect(h.sends.filter((s) => s.msgType === "text")).toHaveLength(0);
      const request = h.manager.getPendingPermissions(agentId)[0]!;
      await h.manager.respondToPermission(agentId, request.id, { behavior: "allow" });
      await running;
      expect(h.service.commandTasks.store.listExecutions()[0]?.status).toBe("completed");
      expect(h.sends.some((s) => s.content.includes("approved"))).toBe(true);
    } finally {
      await h.close();
    }
  },
);

test("Q1 pause prevents pending permission publication", async () => {
  const h = await commandQualityFixture();
  try {
    const config = await h.create("rm -f permission.txt");
    const running = h.service.handleIncomingEvent(
      h.botId,
      h.incoming("source", "rm -f permission.txt"),
    );
    await expect.poll(() => h.created.length).toBe(1);
    const agentId = h.created[0]!;
    await expect.poll(() => h.manager.getPendingPermissions(agentId).length).toBe(1);
    const execution = h.service.commandTasks.store.listExecutions()[0]!;
    await h.service.commandTasks.mutateExecutions("pause", {
      configId: config.id,
      executionIds: [execution.id],
    });
    await running;
    const count = h.sends.length;
    await asInternals<{ transport: LarkChannelTransport }>(
      h.service,
    ).transport.conversation.publishPending(agentId);
    expect(h.sends).toHaveLength(count);
  } finally {
    await h.close();
  }
});

test("Q1 strict pending republishes a failed permission card with successful receipt", async () => {
  let unavailable = true;
  const h = await commandQualityFixture({
    send: async (input) => {
      if (input.msgType === "interactive" && unavailable)
        throw new Error("External card adapter unavailable");
    },
  });
  try {
    await h.create("Answer");
    const running = h.service.handleIncomingEvent(
      h.botId,
      h.incoming("pending-source", "rm -f permission.txt; respond with exactly: pending-approved"),
    );
    await expect.poll(() => h.created.length).toBe(1);
    const agentId = h.created[0]!;
    await expect.poll(() => h.manager.getPendingPermissions(agentId).length).toBe(1);
    await expect.poll(() => h.sends.length).toBeGreaterThan(0);
    expect(h.successfulSends).toEqual([]);
    unavailable = false;
    await asInternals<{ transport: LarkChannelTransport }>(
      h.service,
    ).transport.conversation.publishPending(agentId);
    expect(h.successfulSends).toEqual([expect.objectContaining({ msgType: "interactive" })]);
    expect(h.service.commandTasks.store.listExecutions()[0]?.status).toBe("running");
    const request = h.manager.getPendingPermissions(agentId)[0]!;
    await h.manager.respondToPermission(agentId, request.id, { behavior: "allow" });
    await running;
    expect(h.service.commandTasks.store.listExecutions()[0]).toMatchObject({
      status: "completed",
      result: "pending-approved",
    });
    expect(h.successfulSends.some((input) => input.content.includes("pending-approved"))).toBe(
      true,
    );
  } finally {
    await h.close();
  }
});
