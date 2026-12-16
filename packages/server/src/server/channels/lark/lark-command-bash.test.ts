import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, expect, test } from "vitest";
import { larkCommandBashRunner } from "./lark-command-bash.js";
import { PromptAdmission } from "../../agent/prompt-admission.js";
import type { LarkCommandConfig } from "@getpaseo/protocol/channel/lark/command-types";
const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});
async function fixture() {
  const home = await mkdtemp(path.join(os.tmpdir(), "command-bash-runner-"));
  homes.push(home);
  const runner = larkCommandBashRunner({
    paseoHome: home,
    logger: pino({ level: "silent" }),
    getProject: async (projectId) =>
      projectId === "project"
        ? {
            projectId,
            rootPath: home,
            kind: "directory",
            displayName: "Project",
            createdAt: "now",
            updatedAt: "now",
            archivedAt: null,
          }
        : null,
  });
  const config: LarkCommandConfig = {
    id: "config",
    name: "脚本",
    description: "",
    botId: "bot",
    command: "c1",
    enabled: true,
    createdAt: "now",
    updatedAt: "now",
    processingType: "bash",
    bashScript: "value={{message_text}}\nprintf '%s' \"$value\"",
    prompt: "",
    target: { kind: "workspace", cwd: home, projectId: "project", workspaceId: null },
  };
  return { runner, config, home };
}
test("validates Project without a model or Provider and rejects mismatched or deleted Projects", async () => {
  const h = await fixture();
  await expect(h.runner.validate(h.config)).resolves.toBeUndefined();
  await expect(
    h.runner.validate({ ...h.config, target: { ...h.config.target, cwd: os.tmpdir() } }),
  ).rejects.toThrow("目录不匹配");
  await expect(
    h.runner.validate({ ...h.config, target: { ...h.config.target, projectId: "deleted" } }),
  ).rejects.toThrow("Project 不可用");
  await expect(h.runner.validate({ ...h.config, bashScript: " " })).rejects.toThrow(
    "请输入 Bash 脚本",
  );
});
test("runs literal message and extracted variables in the selected Project", async () => {
  const h = await fixture();
  const text = "order=123 $(touch injected) ' {{other}}";
  h.config.bashScript = "value={{message_text}}\nprintf '%s' \"$value\"; printf '%s' {{order_id}}";
  h.config.promptVariables = [{ name: "order_id", type: "regex", pattern: "order=(\\d+)" }];
  const admission = new PromptAdmission(5_000, "timeout");
  try {
    const result = await h.runner.run({
      execution: { configurationSnapshot: h.config },
      event: {
        text,
        messageId: "m",
        chatId: "chat",
        displayName: "本人",
        openId: "human",
        rawMessage: { text },
        createTime: Date.now(),
      },
      admission,
    } as Parameters<typeof h.runner.run>[0]);
    expect(result).toMatchObject({ stdout: `${text}123`, stderr: "", exitCode: 0, error: null });
    await expect(readFile(path.join(h.home, "injected"))).rejects.toThrow();
  } finally {
    admission.dispose();
  }
});
