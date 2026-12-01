import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AlertTroubleshooterConfigSchema } from "@getpaseo/protocol/messages";
import { writeNodeModeRunnerFixture } from "../../test-utils/node-mode-runner.js";
import { prepareArgosAgentData } from "./argos-agent-runner.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

describe("Argos agent runner", () => {
  it("executes the default runner in Node mode with the selected Project environment", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "paseo-argos-runner-"));
    temporaryDirectories.push(cwd);
    const runnerPath = await writeNodeModeRunnerFixture(cwd, "argos", {
      success: true,
      result_id: "alarm-1",
      input_file: path.join(cwd, "input.json"),
      inspect_file: path.join(cwd, "inspect.json"),
    });
    vi.stubEnv("PASEO_ARGOS_ALERT_RUNNER_PATH", runnerPath);

    const result = await prepareArgosAgentData({
      config: AlertTroubleshooterConfigSchema.parse({
        botId: "bot-1",
        chats: [{ chatId: "oc-1" }],
        target: { kind: "default" },
        troubleshootingSopDoc: "https://example.com/wiki/sop",
        attributionRecordRoot: "https://example.com/wiki/root",
      }),
      workspaceCwd: cwd,
      workItemFile: path.join(cwd, "work-item.json"),
      outputDirectory: cwd,
      auditFile: path.join(cwd, "prepare-result.json"),
      commandEnvironment: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "0",
        PASEO_NODE_ENV: "production",
        BYTEDCLI_PROFILE: "selected-project",
        PASEO_PROJECT_PROXY_PORT: "12345",
      },
    });

    expect(result.launch_environment).toEqual({
      node_mode: "1",
      profile: "selected-project",
      proxy_port: "12345",
      runtime_mode: null,
    });
  });
});
