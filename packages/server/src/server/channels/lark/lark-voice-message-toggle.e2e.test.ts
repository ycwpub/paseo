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

test("isolated RPC persists independent voice settings and defaults legacy/new tasks off", async () => {
  const daemon = await createTestPaseoDaemon();
  const client = new DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    appVersion: "0.19.2",
  });
  try {
    await client.connect();
    await client.fetchAgents({ subscribe: {} });
    expect(client.getLastServerInfoMessage()?.features?.larkVoiceMessageToggle).toBe(true);
    const configured = await client.configureLarkChannel({ createNew: true, name: "voice toggle" });
    expect(configured.error).toBeNull();
    const bot = configured.status!.bots[0]!;
    expect(bot.voiceMessageEnabled).toBe(false);
    const input = {
      name: "task",
      enabled: false,
      botId: bot.id,
      target: { kind: "workspace", cwd: null, workspaceId: null },
      disclosure: { enabled: true, prompt: "" },
    };
    const substitute = await client.createLarkSubstituteMode(
      LarkSubstituteModeCreateInputSchema.parse(input),
    );
    const processor = await client.createLarkGroupMessageProcessor(
      LarkGroupMessageProcessorCreateInputSchema.parse(input),
    );
    expect(substitute.error).toBeNull();
    expect(processor.error).toBeNull();
    expect(substitute.mode?.voiceMessageEnabled).toBe(false);
    expect(processor.processor?.voiceMessageEnabled).toBe(false);
    for (const enabled of [true, false]) {
      const saved = await client.configureLarkChannel({
        botId: bot.id,
        voiceMessageEnabled: enabled,
        answerEvaluationEnabled: !enabled,
      });
      expect(saved.error).toBeNull();
      expect(saved.status?.bots[0]).toMatchObject({
        voiceMessageEnabled: enabled,
        answerEvaluationEnabled: !enabled,
      });
      const mode = await client.updateLarkSubstituteMode({
        modeId: substitute.mode!.id,
        mode: {
          ...substitute.mode!,
          voiceMessageEnabled: !enabled,
          answerEvaluationEnabled: enabled,
        },
      });
      const group = await client.updateLarkGroupMessageProcessor({
        processorId: processor.processor!.id,
        processor: {
          ...processor.processor!,
          voiceMessageEnabled: enabled,
          answerEvaluationEnabled: !enabled,
        },
      });
      expect(mode.error).toBeNull();
      expect(group.error).toBeNull();
      const disk = JSON.parse(
        await readFile(path.join(daemon.paseoHome, "channels", "lark.json"), "utf8"),
      );
      expect(disk.bots[0].config).toMatchObject({
        voiceMessageEnabled: enabled,
        answerEvaluationEnabled: !enabled,
      });
      const reopened = await LarkChannelStore.open({
        paseoHome: daemon.paseoHome,
        logger: pino({ level: "silent" }),
      });
      expect(reopened.getStatus().bots[0]?.voiceMessageEnabled).toBe(enabled);
      const modes = await LarkSubstituteModeStore.open(daemon.paseoHome);
      const groups = await LarkGroupMessageProcessorStore.open(daemon.paseoHome);
      expect(modes.get(substitute.mode!.id)).toMatchObject({
        voiceMessageEnabled: !enabled,
        answerEvaluationEnabled: enabled,
      });
      expect(groups.get(processor.processor!.id)).toMatchObject({
        voiceMessageEnabled: enabled,
        answerEvaluationEnabled: !enabled,
      });
      const unchanged = await client.configureLarkChannel({ botId: bot.id, name: "renamed" });
      expect(unchanged.status?.bots[0]?.voiceMessageEnabled).toBe(enabled);
    }
    console.info(
      "VOICE_TOGGLE_RPC_DISK_PASS",
      JSON.stringify({
        port: daemon.port,
        defaultOff: true,
        independentlySaved: true,
        reopened: true,
      }),
    );
  } finally {
    await client.close();
    await daemon.close();
  }
}, 30_000);
