import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import pino from "pino";
import { describe, expect, it } from "vitest";
import { LarkChannelStore } from "../lark-channel-store.js";
import { LarkChannelConfigureRequestSchema } from "@getpaseo/protocol/channel/lark/rpc-schemas";
describe("Lark native settings wiring", () => {
  it("persists optional settings per bot and carries them through status and configure schemas", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "paseo-lark-settings-"));
    try {
      const store = await LarkChannelStore.open({
        paseoHome: home,
        logger: pino({ level: "silent" }),
      });
      const first = await store.configure({ createNew: true, name: "one" });
      const second = await store.configure({ createNew: true, name: "two" });
      const request = LarkChannelConfigureRequestSchema.parse({
        type: "channel.lark.configure.request",
        requestId: "i",
        botId: first.id,
        agentDock: { sessionScope: "user" },
      });
      expect(request).toHaveProperty("agentDock.sessionScope", "user");
      await store.configure({ botId: first.id, agentDock: request.agentDock });
      await store.configure({ botId: first.id, name: "renamed" });
      const reopened = await LarkChannelStore.open({
        paseoHome: home,
        logger: pino({ level: "silent" }),
      });
      expect(reopened.getStatus().bots.find((bot) => bot.id === first.id)).toHaveProperty(
        "agentDock.sessionScope",
        "user",
      );
      expect(
        reopened.getStatus().bots.find((bot) => bot.id === second.id)?.agentDock,
      ).toBeUndefined();
      expect(reopened.getConfig(first.id).agentDock?.access.highRiskAllowedOpenIds).toEqual([]);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});
