import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { LarkCapabilityLedger } from "./ledger.js";
import { LarkNativePersonalReactions } from "./native-personal.js";

it("locks an ask card to its account version, actual operator and first route choice", async () => {
  const ledger = await LarkCapabilityLedger.open(
    path.join(await mkdtemp(path.join(tmpdir(), "personal-route-")), "ledger.json"),
  );
  let version = "1";
  const run = vi.fn(async () => {});
  const host = new LarkNativePersonalReactions(ledger, {
    fence: async () => version,
    message: async () => null,
    card: async () => ({ messageId: "card" }),
    main: async () => "main",
    independent: async () => "side",
    run,
  });
  const input = {
    accountId: "account",
    event: {
      botId: "b",
      appId: "app",
      chatId: "chat",
      messageId: "source",
      emoji: "OK",
      operatorId: "ou_user",
      operatorIdentity: "open_id" as const,
      operatorType: "user" as const,
    },
    message: { chatId: "chat", messageId: "source", text: "work" },
    prompt: "work",
    deliveryId: "delivery",
    route: "ask" as const,
  };
  await host.dispatch(input);
  const key = ledger.list("personal-reaction")[0]!.key;
  const action = {
    appId: "app",
    chatId: "chat",
    messageId: "card",
    userOpenId: "other",
    formValue: {},
    value: { key, route: "main" },
  };
  expect((await host.action("b", action)).toast.type).toBe("error");
  version = "2";
  expect((await host.action("b", { ...action, userOpenId: "ou_user" })).toast.type).toBe("error");
  version = "1";
  expect((await host.action("b", { ...action, userOpenId: "ou_user" })).toast.type).toBe("success");
  expect(
    (
      await host.action("b", {
        ...action,
        userOpenId: "ou_user",
        value: { key, route: "independent" },
      })
    ).toast.type,
  ).toBe("error");
  expect(run).toHaveBeenCalledExactlyOnceWith("main", expect.objectContaining({ route: "main" }));
});

it("never invents a main session and keeps independent output local", async () => {
  const ledger = await LarkCapabilityLedger.open(
    path.join(await mkdtemp(path.join(tmpdir(), "personal-main-")), "ledger.json"),
  );
  const run = vi.fn(async () => {}),
    card = vi.fn(async () => ({ messageId: "card" }));
  const host = new LarkNativePersonalReactions(ledger, {
    fence: async () => "1",
    message: async () => null,
    card,
    main: async () => null,
    independent: async () => "side",
    run,
  });
  const input = {
    accountId: "account",
    event: {
      botId: "b",
      appId: "app",
      chatId: "chat",
      messageId: "source",
      emoji: "OK",
      operatorId: "ou_user",
      operatorIdentity: "open_id" as const,
      operatorType: "user" as const,
    },
    message: { chatId: "chat", messageId: "source", text: "work" },
    prompt: "work",
    deliveryId: "delivery",
    route: "main" as const,
  };
  await expect(host.dispatch(input)).rejects.toThrow("No main session");
  expect(run).not.toHaveBeenCalled();
  await host.dispatch({ ...input, route: "independent" });
  expect(run).toHaveBeenCalledExactlyOnceWith(
    "side",
    expect.objectContaining({ route: "independent" }),
  );
  expect(card).not.toHaveBeenCalled();
});
