import { mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { asInternals } from "../../test-utils/class-mocks.js";
import type { LarkChannelTransport } from "./lark-channel-transport.js";
import type { LarkCommandDeliveryBindings } from "./lark-command-delivery-bindings.js";
import { commandQualityFixture } from "./lark-command-quality-fixture.js";

test("Q2 ledger failure before reply releases command bindings on exit", async () => {
  let ready = () => {};
  let finish = () => {};
  const reached = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const h = await commandQualityFixture({
    client: {
      beforeTurnComplete: async () => {
        ready();
        await gate;
      },
    },
  });
  const file = path.join(h.home, "channels", "lark-command-executions.json");
  const backup = file + ".backup";
  try {
    await h.create("Answer");
    const running = h.service.handleIncomingEvent(h.botId, h.incoming());
    await reached;
    const transport = asInternals<{ transport: LarkChannelTransport }>(h.service).transport;
    expect(asInternals<{ invocations: Map<string, unknown> }>(transport).invocations.size).toBe(1);
    await rename(file, backup);
    await mkdir(file);
    finish();
    await expect(running).rejects.toMatchObject({ code: "EISDIR" });
    await rm(file, { recursive: true });
    await rename(backup, file);
    expect(asInternals<{ invocations: Map<string, unknown> }>(transport).invocations.size).toBe(0);
    const bindings = asInternals<{ commandDeliveryBindings: LarkCommandDeliveryBindings }>(
      h.service,
    ).commandDeliveryBindings;
    expect(asInternals<{ bindings: Map<string, unknown> }>(bindings).bindings.size).toBe(0);
    expect(h.successfulSends).toEqual([]);
    expect(transport.listAnswerEvaluations()).toEqual([]);
    expect(transport.conversation.listVoiceSummaries()).toEqual([]);
  } finally {
    finish();
    await h.close().catch((error) => {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "EISDIR") throw error;
    });
  }
});
