import { readFile } from "node:fs/promises";
import path from "node:path";
import pino from "pino";
import { expect, test } from "vitest";
import {
  LarkSubstituteModeCreateInputSchema,
  LarkGroupMessageProcessorCreateInputSchema,
} from "@getpaseo/protocol/messages";
import { createTestPaseoDaemon } from "../../test-utils/paseo-daemon.js";
import { DaemonClient } from "../../test-utils/daemon-client.js";
import { LarkChannelStore } from "./lark-channel-store.js";
import { LarkSubstituteModeStore } from "./lark-substitute-mode-store.js";
import { LarkGroupMessageProcessorStore } from "./lark-group-message-processor-store.js";

test("isolated daemon RPC persists independent reply modes and reads them back from physical stores", async () => {
  const daemon = await createTestPaseoDaemon();
  const client = new DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    appVersion: "0.19.2",
  });
  try {
    await client.connect();
    await client.fetchAgents({ subscribe: {} });
    expect(client.getLastServerInfoMessage()?.features?.larkReplyMode).toBe(true);
    const configured = await client.configureLarkChannel({
      createNew: true,
      name: "reply bot",
      appId: "cli_isolated_reply_mode",
      appSecret: "isolated-test-only",
    });
    expect(configured.error).toBeNull();
    const bot = configured.status?.bots[0];
    if (!bot) throw new Error("Missing bot");
    expect(bot.replyMode).toBe("thread");
    const target = { kind: "workspace", cwd: null, workspaceId: null };
    const substitute = await client.createLarkSubstituteMode(
      LarkSubstituteModeCreateInputSchema.parse({
        name: "reply substitute",
        enabled: false,
        botId: bot.id,
        target,
        disclosure: { enabled: true, prompt: "" },
        replyMode: "direct",
      }),
    );
    const group = await client.createLarkGroupMessageProcessor(
      LarkGroupMessageProcessorCreateInputSchema.parse({
        name: "reply group",
        enabled: false,
        botId: bot.id,
        target,
        replyMode: "thread",
      }),
    );
    expect(substitute.error).toBeNull();
    expect(group.error).toBeNull();
    for (const replyMode of ["direct", "thread"] as const) {
      const saved = await client.configureLarkChannel({ botId: bot.id, replyMode });
      expect(saved.error).toBeNull();
      expect(saved.status?.bots[0]?.replyMode).toBe(replyMode);
      const disk = JSON.parse(
        await readFile(path.join(daemon.paseoHome, "channels/lark.json"), "utf8"),
      );
      expect(disk.bots[0].config.replyMode).toBe(replyMode);
      const reopened = await LarkChannelStore.open({
        paseoHome: daemon.paseoHome,
        logger: pino({ level: "silent" }),
      });
      expect(reopened.getStatus().bots[0]?.replyMode).toBe(replyMode);
    }
    const modes = await LarkSubstituteModeStore.open(daemon.paseoHome);
    const processors = await LarkGroupMessageProcessorStore.open(daemon.paseoHome);
    expect(modes.get(substitute.mode!.id)?.replyMode).toBe("direct");
    expect(processors.get(group.processor!.id)?.replyMode).toBe("thread");
    expect(
      (await client.listLarkSubstituteModes()).modes.find((mode) => mode.id === substitute.mode!.id)
        ?.replyMode,
    ).toBe("direct");
    expect(
      (await client.listLarkGroupMessageProcessors()).processors.find(
        (item) => item.id === group.processor!.id,
      )?.replyMode,
    ).toBe("thread");
    console.info(
      "LARK_REPLY_MODE_PHYSICAL_EVIDENCE",
      JSON.stringify({
        bot: "thread",
        substitute: "direct",
        group: "thread",
        port: daemon.port,
        reopened: true,
      }),
    );
  } finally {
    await client.close();
    await daemon.close();
  }
}, 30000);
