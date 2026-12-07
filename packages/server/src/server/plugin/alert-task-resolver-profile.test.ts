import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AlertTroubleshooterConfigSchema } from "@getpaseo/protocol/messages";
import { BambooBotCredentialResolver } from "./bamboo-bot-credential-resolver.js";
import { BambooBotCredentialStore } from "./bamboo-bot-credential-store.js";
import { LarkChannelStore } from "../channels/lark/lark-channel-store.js";
import { taskAuthMismatches } from "./alert-task-auth-diagnostics.js";
import { createTestLogger } from "../../test-utils/test-logger.js";

describe("actual resolver effective profiles", () => {
  it.each(["LARKSUITE_CLI_PROFILE", "LARK_CLI_PROFILE"])(
    "captures %s independently and rejects a later profile change",
    async (key) => {
      const home = await mkdtemp(path.join(os.tmpdir(), "task-resolver-profile-"));
      try {
        const channels = new LarkChannelStore({ paseoHome: home, logger: createTestLogger() });
        await channels.initialize();
        const bot = await channels.configure({ appId: "app-a", appSecret: "secret-a" });
        const config = AlertTroubleshooterConfigSchema.parse({
          bot: { kind: "existing", botId: bot.id },
          chats: [{ chatId: "fixture-chat" }],
          attributionRecordRoot: "https://example.feishu.cn/wiki/original",
          troubleshootingSopDoc: "https://example.feishu.cn/wiki/sop",
        });
        const resolver = new BambooBotCredentialResolver(
          channels,
          new BambooBotCredentialStore(home),
        );
        const base = { [key]: "lark-original", BYTEDCLI_PROFILE: "host-unrelated" };
        const env = await resolver.commandEnvironment(config, base);
        const original = await resolver.taskAuthBinding(config, base);
        expect(original.larkCliProfile).toBe("lark-original");
        expect(original.bytedcliProfile).toBe(env.BYTEDCLI_PROFILE);
        expect(original.bytedcliProfile).not.toBe(original.larkCliProfile);
        expect(env[key]).toBe("lark-original");
        const current = await resolver.taskAuthBinding(config, { ...base, [key]: "lark-next" });
        expect(taskAuthMismatches(original, current)).toEqual(["larkCliProfile"]);
        expect(
          (
            await resolver.taskAuthBinding(config, {
              LARKSUITE_CLI_PROFILE: "one",
              LARK_CLI_PROFILE: "two",
            })
          ).larkCliProfile,
        ).toBeNull();
        expect((await resolver.taskAuthBinding(config, {})).larkCliProfile).toBeNull();
        expect(base).toEqual({ [key]: "lark-original", BYTEDCLI_PROFILE: "host-unrelated" });
      } finally {
        await rm(home, { recursive: true, force: true });
      }
    },
  );
});
