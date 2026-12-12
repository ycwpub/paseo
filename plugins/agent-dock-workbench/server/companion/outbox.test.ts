import { expect, test, vi } from "vitest";
import { createPluginNativeBridge } from "@getpaseo/plugin/server";
import { CompanionService } from "./service.js";
import { fixture } from "./fixtures.js";

test("Lark drafts persist reply options and use only the typed native bridge after confirmation", async () => {
  const f = await fixture();
  const request = vi.fn(async () => ({ messageId: "om_sent", chatId: "oc_resolved" }));
  const native = createPluginNativeBridge(request);
  const service = new CompanionService({ file: f.file, paseo: f.paseo, native });
  await service.command({ type: "main.adopt", agentId: "main", name: "Main" });
  const state = await service.command({
    type: "draft.create",
    channel: "lark_reply",
    target: "Engineering",
    body: "Review ready",
    payload: { chat: "Team", replyTo: "om_root", inThread: false, at: ["ou_reviewer"] },
  });
  const draft = state.drafts[0];
  expect(draft.payload).toEqual({
    chat: "Team",
    replyTo: "om_root",
    inThread: false,
    at: ["ou_reviewer"],
  });
  expect(request).not.toHaveBeenCalled();
  await expect(
    service.command(
      { type: "draft.send", draftId: draft.id, confirmed: true, retryUncertain: false },
      "agent",
    ),
  ).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
  await service.command({
    type: "draft.send",
    draftId: draft.id,
    confirmed: true,
    retryUncertain: false,
  });
  expect(request).toHaveBeenCalledExactlyOnceWith({
    method: "lark.draft",
    input: {
      ownerAgentId: "main",
      chat: "Team",
      text: "Review ready",
      replyTo: "om_root",
      inThread: false,
      at: ["ou_reviewer"],
      idempotencyKey: draft.idempotencyKey,
    },
  });
  const restored = new CompanionService({ file: f.file, paseo: f.paseo, native });
  await restored.command({
    type: "draft.send",
    draftId: draft.id,
    confirmed: true,
    retryUncertain: false,
  });
  expect(request).toHaveBeenCalledTimes(1);
});
