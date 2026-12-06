import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AlertTroubleshooterConfigSchema } from "@getpaseo/protocol/messages";
import type { AlertTroubleshooterRecordExecutionInput } from "./alert-troubleshooter-agent-execution.js";
import { AlertTroubleshooterPendingError } from "./alert-troubleshooter-failure-policy.js";
import {
  BambooClosedLoopAuditPendingError,
  classifyBambooFailureCategory,
} from "./bamboo-failure-taxonomy.js";
import { bambooDateKeys } from "./bamboo-date-range.js";
import { bambooAgentArtifactPaths } from "./bamboo-agent-artifact-store.js";
import { BambooWorkflowRecordStore } from "./bamboo-workflow-record-store.js";
import type { AlertTroubleshooterRecordStore } from "./alert-troubleshooter-record-store.js";
import * as publicLoop from "./bamboo-public-closed-loop.js";

const directories: string[] = [];
const CONFIG = AlertTroubleshooterConfigSchema.parse({
  botId: "selected-bot",
  chats: [{ chatId: "oc_one" }, { chatId: "oc_two" }],
  troubleshootingSopDoc: "https://example.com/wiki/sop",
  attributionRecordRoot: "https://example.com/wiki/root",
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function harness(mode: "single" | "batch" = "single") {
  const cwd = await realpath(await mkdtemp(path.join(tmpdir(), "bamboo-public-loop-test-")));
  directories.push(cwd);
  const resultDirectory = path.join(cwd, ".tmp/original-results");
  await mkdir(resultDirectory, { recursive: true });
  // A local executable fixture never runs a business scan or upstream write.
  const bin = path.join(cwd, "bin");
  await mkdir(bin);
  const executable = path.join(bin, "life-settle-ai-assistant");
  await writeFile(
    executable,
    `#!/usr/bin/env node
if (process.argv[3] === "guide") {
  console.log("Guide " + process.argv[4] + "\\nnode scripts/bamboo/bamboo-alert-runner.mjs prepare-single-alert");
} else {
  console.log(JSON.stringify({args: process.argv.slice(2), cwd: process.cwd(),
    bot: process.env.FEISHU_BOT_APP_ID, secret: process.env.FEISHU_BOT_APP_SECRET,
    electron: process.env.ELECTRON_RUN_AS_NODE, home: process.env.HOME,
    legacyUserToken: process.env.PASEO_BAMBOO_BYTEDCLI_PROFILE && process.env.LARKSUITE_CLI_USER_ACCESS_TOKEN ? "present" : undefined,
    auth: process.env.BYTEDCLI_CONFIG_DIR, bashEnv: process.env.BASH_ENV}));
}
`,
  );
  await chmod(executable, 0o755);
  const runner = path.join(cwd, "skills/bamboo/scripts/bamboo-alert-runner.mjs");
  await mkdir(path.dirname(runner), { recursive: true });
  await writeFile(
    runner,
    `
import { appendFile, readFile, writeFile } from "node:fs/promises";
const args = process.argv.slice(2);
const option = (name) => args[args.indexOf(name) + 1];
await appendFile(${JSON.stringify(path.join(cwd, "host-verification.jsonl"))},
  JSON.stringify({ args, cwd: process.cwd(), node: process.release.name,
    bot: process.env.FEISHU_BOT_APP_ID, home: process.env.HOME,
    legacyUserToken: process.env.PASEO_BAMBOO_BYTEDCLI_PROFILE && process.env.LARKSUITE_CLI_USER_ACCESS_TOKEN ? "present" : undefined,
    auth: process.env.BYTEDCLI_CONFIG_DIR, electron: process.env.ELECTRON_RUN_AS_NODE,
    bashEnv: process.env.BASH_ENV }) + "\\n");
if (!["verify-single-alert", "final-drain-check", "render-run-report"].includes(args[0])) {
  throw new Error("Unexpected business command");
}
if (args[0] !== "render-run-report") {
  const original = JSON.parse(await readFile(option("--work-items-file"), "utf8"));
  if ((original.original_claim ?? original[0]?.original_claim) !== "fixture-original") throw new Error("Wrong original work items");
}
const output = option("--output-file");
const payload = await readFile(output + ".fixture.json", "utf8");
await writeFile(output, payload);
console.log(payload);
`,
  );
  const commands = [
    "prepare-single-troubleshoot-data",
    "publish-troubleshooting-doc",
    "publish-sop-doc",
    "validate-model-result-json",
    "validate-result-dir",
    "close-ready-work-items",
    "auto-troubleshoot-drain",
    "final-drain-check",
    "render-run-report",
    "prepare-single-alert",
    "verify-single-alert",
    "resume-auto-orchestration",
    "prepare-auto-troubleshoot",
    "split-work-items",
    "validate-report-draft",
    "validate-sop-draft",
    "merge-published-result",
    "prepare-review",
    "finalize-review",
    "validate-review-binding",
    "record-agent-state",
    "close-prepared-work-items",
  ];
  await writeFile(
    path.join(path.dirname(runner), "bamboo-alert-runner-contracts.mjs"),
    `export const commands = ${JSON.stringify(commands.map((name) => ({ name })))};`,
  );
  vi.stubEnv("PATH", `${bin}${path.delimiter}${process.env.PATH}`);
  const launchAgent = vi.fn<AlertTroubleshooterRecordExecutionInput["launchAgent"]>(async () => ({
    agentId: "parent-1",
    lastMessage: "All done",
  }));
  const continueAgent = vi.fn<AlertTroubleshooterRecordExecutionInput["continueAgent"]>(
    async () => ({ agentId: "parent-1", lastMessage: "All done" }),
  );
  const input = {
    config: CONFIG,
    state: { pluginId: "bamboo-reconciliation-troubleshooter" },
    project: { projectId: "project-1" },
    record: {
      recordId: "local-request",
      uniqueId: "123",
      resultId: "123",
      tableDate: "20261202",
      messageId: "om_original",
      chatId: "oc_one",
      chatName: null,
      messageText: "Original alert",
      messageTime: null,
      trigger: "message",
      extra: {
        paseoWorkflow: {
          mode,
          cwd,
          resultDirectory,
          dateKeys: ["20261120", "20261119", "20261118"],
          ...(mode === "batch"
            ? {
                scanInputs: {
                  groupIds: CONFIG.chats.map((chat) => chat.chatId),
                  scanDirUrl: CONFIG.attributionRecordRoot,
                  troubleshootingSopDoc: CONFIG.troubleshootingSopDoc,
                },
              }
            : {}),
        },
      },
    },
    item: { id: "queue-1", agentId: null, attempts: 1 },
    workspace: { cwd: path.join(cwd, "task-workspace"), workspaceId: "task-workspace" },
    commandEnvironment: {
      ...process.env,
      FEISHU_BOT_APP_ID: "selected-app",
      FEISHU_BOT_APP_SECRET: "fixture-secret",
      ELECTRON_RUN_AS_NODE: "1",
      PASEO_MANAGED_CLAUDE_API_KEY: "fixture-managed-key",
    },
    prompt: "Original processing instructions",
    launchAgent,
    continueAgent,
  } as unknown as AlertTroubleshooterRecordExecutionInput;
  await writeFile(
    path.join(resultDirectory, mode === "single" ? "work-items-123.json" : "work-items.json"),
    JSON.stringify({ original_claim: "fixture-original" }),
  );
  if (mode === "single") {
    for (const name of ["123.json", "123.review.json", "close-123.json"]) {
      await writeFile(path.join(resultDirectory, name), "{}");
    }
  }
  return { cwd, resultDirectory, runner, input, launchAgent, continueAgent };
}

async function writeAudit(directory: string, name: string, value: unknown) {
  await writeFile(path.join(directory, name), JSON.stringify(value));
  if (["single-summary.json", "run-summary.json", "run-report.json"].includes(name)) {
    await writeFile(path.join(directory, name + ".fixture.json"), JSON.stringify(value));
  }
}

function singleAudit() {
  return {
    kind: "bamboo_single_alert_verification",
    result_id: "123",
    ready_to_report_complete: true,
    status: "succeeded",
    summary: "Verified business finding",
    ai_result: "https://example.com/wiki/report",
    blockers: [],
    business_close: { success: true },
    notification_close: {
      success: true,
      card_update_status: "not_required",
      card_update_reason: "Authoritative zero",
      message_reply_status: "succeeded",
    },
    review_mode: "fresh_context",
    review_details: {
      readonly_isolation: "instruction_only",
      fallback_reason: "No tool isolation",
    },
    audit_paths: { review: "123.review.json", close: "close-123.json" },
  };
}

async function legacyHarness() {
  const h = await harness();
  delete h.input.record.extra?.paseoWorkflow;
  h.input.record.recordId = "rec_legacy";
  h.input.record.tableDate = "20261120";
  const paths = bambooAgentArtifactPaths({
    workspaceCwd: h.cwd,
    resultId: "123",
    queueItemId: "old-queue-id",
    attempt: 3,
  });
  await mkdir(path.dirname(paths.preparedAudit), { recursive: true });
  await mkdir(path.join(h.cwd, "projects"), { recursive: true });
  await writeAudit(path.join(h.cwd, "projects"), "workspaces.json", [
    {
      projectId: "project-1",
      workspaceId: "original-workspace",
      cwd: h.cwd,
      archivedAt: null,
    },
  ]);
  await writeAudit(paths.runDirectory, "run-input.json", {
    version: 1,
    result_id: "123",
    record: h.input.record,
    queue_item_id: "old-queue-id",
    attempt: 3,
  });
  await writeAudit(path.dirname(paths.preparedAudit), path.basename(paths.preparedAudit), {
    result_id: "123",
    work_item: { result_id: "123" },
  });
  const workItem = {
    result_id: "123",
    record_id: h.input.record.recordId,
    task_date: h.input.record.tableDate,
    base_token: "old-base",
    table_id: "old-table",
    troubleshooting_sop_doc: CONFIG.troubleshootingSopDoc,
    original_claim: "fixture-original",
    source: "paseo-bamboo-agent-orchestrator",
  };
  await writeAudit(paths.runDirectory, path.basename(paths.workItem), workItem);
  await writeAudit(paths.runDirectory, path.basename(paths.workItems), [workItem]);
  await writeAudit(paths.runDirectory, path.basename(paths.resultWorkItems), [workItem]);
  for (const name of ["123.json", "123.review.json", "close-123.json"]) {
    await writeAudit(paths.runDirectory, name, {});
  }
  const collection = {
    getRecord: vi.fn(async () => h.input.record),
    getRecordByUniqueId: vi.fn(async () => h.input.record),
    upsertMessage: vi.fn(),
    listUnclaimed: vi.fn(),
    markRunning: vi.fn(),
    markSucceeded: vi.fn(),
    markPaused: vi.fn(),
    markFailed: vi.fn(),
  } satisfies AlertTroubleshooterRecordStore;
  const store = new BambooWorkflowRecordStore(h.cwd, collection);
  h.input.record = (await store.getRecord({
    config: { ...CONFIG, troubleshootingEnabled: true },
    projectId: "project-1",
    pluginId: "bamboo",
    recordId: h.input.record.recordId,
    tableDate: h.input.record.tableDate,
  }))!;
  return { ...h, paths, store };
}

describe("public Bamboo command boundary", () => {
  it("builds root CLI arguments for the exact fractional-minute window", () => {
    expect(
      publicLoop.buildBambooGroupScanArgs({
        config: CONFIG,
        window: { start: new Date("2026-12-01T23:59:30Z"), end: new Date("2026-12-02T00:30:00Z") },
        resultDirectory: "/project/.tmp/stable",
      }),
    ).toEqual([
      "bamboo",
      "groups-scan-and-troubleshoot",
      "--group-id",
      "oc_one,oc_two",
      "--scan-dir-url",
      CONFIG.attributionRecordRoot,
      "--troubleshooting-sop-doc",
      CONFIG.troubleshootingSopDoc,
      "--scan-minutes",
      "30.5",
      "--end-time",
      "2026-12-02T00:30:00.000Z",
      "--result-dir",
      "/project/.tmp/stable",
      ...bambooDateKeys(CONFIG.dateLookbackDays, new Date("2026-12-02T00:30:00Z")).flatMap(
        (date) => ["--date-key", date],
      ),
    ]);
  });

  it("rejects invalid or empty windows", () => {
    expect(() =>
      publicLoop.buildBambooGroupScanArgs({
        config: CONFIG,
        window: { start: new Date(0), end: new Date(0) },
        resultDirectory: "/tmp/stable",
      }),
    ).toThrow("window");
  });

  it("runs an installed executable without a shell, preserving cwd and selected credentials", async () => {
    const h = await harness();
    const stdout = await publicLoop.runPublicBambooCommand(["bamboo", "fixture", "; echo nope"], {
      cwd: h.cwd,
      env: h.input.commandEnvironment,
    });
    expect(JSON.parse(stdout)).toEqual({
      args: ["bamboo", "fixture", "; echo nope"],
      cwd: h.cwd,
      bot: "selected-app",
      secret: "fixture-secret",
      home: process.env.HOME,
    });
  });

  it("merges partial selected-bot overrides with inherited HOME and auth configuration", async () => {
    const h = await harness();
    vi.stubEnv("BYTEDCLI_CONFIG_DIR", path.join(h.cwd, "original-auth"));
    vi.stubEnv("BASH_ENV", "/unsafe/startup");
    vi.stubEnv("ELECTRON_RUN_AS_NODE", "1");
    const output = JSON.parse(
      await publicLoop.runPublicBambooCommand(["bamboo", "fixture"], {
        cwd: h.cwd,
        env: {
          PATH: process.env.PATH,
          FEISHU_BOT_APP_ID: "selected-app",
          FEISHU_BOT_APP_SECRET: "fixture-secret",
        },
      }),
    );
    expect(output).toMatchObject({ home: process.env.HOME, auth: process.env.BYTEDCLI_CONFIG_DIR });
    expect(output).not.toHaveProperty("electron");
    expect(output).not.toHaveProperty("bashEnv");
  });

  it("keeps a selected bot isolated when the daemon has an unrelated user token", async () => {
    vi.stubEnv("LARKSUITE_CLI_USER_ACCESS_TOKEN", "unrelated-user-token");
    const h = await harness();
    delete h.input.commandEnvironment!.LARKSUITE_CLI_USER_ACCESS_TOKEN;
    h.input.commandEnvironment!.PASEO_BAMBOO_BYTEDCLI_PROFILE = "paseo-bamboo-selected";
    const output = JSON.parse(
      await publicLoop.runPublicBambooCommand(["bamboo", "fixture"], {
        cwd: h.cwd,
        env: h.input.commandEnvironment,
      }),
    );
    expect(output).not.toHaveProperty("legacyUserToken");
    expect(output.bot).toBe("selected-app");
    expect(output.home).toBe(process.env.HOME);
  });

  it("preserves explicit original dates over config and scan end", () => {
    const args = publicLoop.buildBambooGroupScanArgs({
      config: { ...CONFIG, dateLookbackDays: 7 },
      window: { start: new Date("2026-12-01T23:59:30Z"), end: new Date("2026-12-02T00:30:00Z") },
      resultDirectory: "/project/.tmp/stable",
      dateKeys: ["20261120", "20261119", "20261118"],
    });
    expect(args.slice(-6)).toEqual([
      "--date-key",
      "20261120",
      "--date-key",
      "20261119",
      "--date-key",
      "20261118",
    ]);
  });

  it("derives all configured lookback dates from scan end rather than the current date", () => {
    const args = publicLoop.buildBambooGroupScanArgs({
      config: { ...CONFIG, dateLookbackDays: 4 },
      window: { start: new Date("2025-01-01T15:30:00Z"), end: new Date("2025-01-01T16:30:00Z") },
      resultDirectory: "/project/.tmp/stable",
    });
    expect(args.slice(-8)).toEqual([
      "--date-key",
      "20250102",
      "--date-key",
      "20250101",
      "--date-key",
      "20241231",
      "--date-key",
      "20241230",
    ]);
  });

  it.each(
    [[], ["20260230"], ["today"], ["20261120", "20261120"]].map((dateKeys) => ({ dateKeys })),
  )("rejects invalid original dates $dateKeys", ({ dateKeys }) => {
    expect(() =>
      publicLoop.buildBambooGroupScanArgs({
        config: CONFIG,
        window: { start: new Date(0), end: new Date(60_000) },
        resultDirectory: "/project/.tmp/stable",
        dateKeys,
      }),
    ).toThrow("date");
  });
});

describe("executeBambooPublicClosedLoop", () => {
  it.each([false, true])(
    "leads actual parent instructions with the configured prompt on resume=%s",
    async (resume) => {
      const h = await harness();
      await writeAudit(h.resultDirectory, "single-summary.json", singleAudit());
      h.input.prompt = "处理 result_id=123，按项目 settlement 的 SOP 查询真实证据。";
      if (resume) h.input.item.agentId = "parent-1";
      await publicLoop.executeBambooPublicClosedLoop(h.input);
      const prompt = resume
        ? h.continueAgent.mock.calls[0]?.[1].prompt
        : h.launchAgent.mock.calls[0]?.[0].prompt;
      expect(prompt?.startsWith(h.input.prompt)).toBe(true);
      expect(prompt).toContain("resume-auto-orchestration");
      expect(prompt).toContain(h.resultDirectory);
    },
  );
  it("executes a recovered legacy Base record using original workspace, prepare and work-items refs", async () => {
    const h = await legacyHarness();
    const before = await readFile(h.paths.workItems, "utf8");
    await writeAudit(h.paths.runDirectory, "single-summary.json", singleAudit());
    await publicLoop.executeBambooPublicClosedLoop(h.input);
    const prompt = h.launchAgent.mock.calls[0]?.[0].prompt;
    expect(prompt).toContain(h.paths.preparedAudit);
    expect(prompt).toContain(h.paths.workItems);
    expect(prompt).toContain("Do not run prepare-single-alert");
    expect(prompt).toContain("resume-auto-orchestration");
    expect(h.launchAgent.mock.calls[0]?.[0].cwd).toBe(h.cwd);
    const receipt = JSON.parse(
      (await readFile(path.join(h.cwd, "host-verification.jsonl"), "utf8")).trim(),
    );
    expect(receipt.args).toContain(h.paths.workItems);
    expect(receipt.args).toContain(h.paths.runDirectory);
    expect(await readFile(h.paths.workItems, "utf8")).toBe(before);
  });

  it.each(["workItems", "preparedAudit"] as const)(
    "leaves recovered legacy records pending before parent launch if original %s disappears",
    async (name) => {
      const h = await legacyHarness();
      await rm(h.paths[name]);
      await expect(publicLoop.executeBambooPublicClosedLoop(h.input)).rejects.toBeInstanceOf(
        AlertTroubleshooterPendingError,
      );
      expect(h.launchAgent).not.toHaveBeenCalled();
      expect(h.continueAgent).not.toHaveBeenCalled();
      await expect(readFile(path.join(h.cwd, "host-verification.jsonl"))).rejects.toThrow();
    },
  );

  it("still lets a new local single request prepare and complete from fresh physical artifacts", async () => {
    const h = await harness();
    const collection = {} as AlertTroubleshooterRecordStore;
    const store = new BambooWorkflowRecordStore(h.cwd, collection);
    const request = await store.upsertManualResult({
      config: CONFIG,
      projectId: "project-1",
      pluginId: "bamboo",
      resultId: "123",
    });
    h.input.record = await store.bindExecutionWorkspace(request, h.cwd, {
      config: CONFIG,
      projectId: "project-1",
      workspaceId: "new-workspace",
    });
    const directory = (h.input.record.extra!.paseoWorkflow as { resultDirectory: string })
      .resultDirectory;
    h.launchAgent.mockImplementationOnce(async () => {
      await mkdir(directory, { recursive: true });
      await writeAudit(directory, "work-items-123.json", { original_claim: "fixture-original" });
      for (const name of ["123.json", "123.review.json", "close-123.json"]) {
        await writeAudit(directory, name, {});
      }
      await writeAudit(directory, "single-summary.json", singleAudit());
      return { agentId: "new-parent", lastMessage: "Prepared and verified new single" };
    });
    const result = await publicLoop.executeBambooPublicClosedLoop(h.input);
    expect(result.completion.status).toBe("succeeded");
    expect(h.launchAgent.mock.calls[0]?.[0].prompt).toContain(
      "Use prepare-single-alert for new requests only",
    );
    expect(h.launchAgent.mock.calls[0]?.[0].prompt).not.toContain("resume-auto-orchestration with");
  });

  it("launches only the parent with installed guide, scoped memory, original paths and sanitized env", async () => {
    const h = await harness();
    await writeAudit(h.resultDirectory, "single-summary.json", singleAudit());
    const result = await publicLoop.executeBambooPublicClosedLoop(h.input);
    expect(result.persistenceHandled).toBe(true);
    expect(result.completion).toEqual({
      status: "succeeded",
      summary: "Verified business finding",
      documentUrl: "https://example.com/wiki/report",
    });
    expect(result.report?.readyToReportComplete).toBe(true);
    expect(h.launchAgent).toHaveBeenCalledTimes(1);
    const stage = h.launchAgent.mock.calls[0]?.[0] as unknown as Record<string, unknown>;
    expect(stage).toMatchObject({ stage: "parent_orchestration", cwd: h.cwd });
    expect(stage.env).toMatchObject({
      FEISHU_BOT_APP_ID: "selected-app",
      FEISHU_BOT_APP_SECRET: "fixture-secret",
    });
    expect(stage.env).not.toHaveProperty("ELECTRON_RUN_AS_NODE");
    expect(stage.env).not.toHaveProperty("PASEO_MANAGED_CLAUDE_API_KEY");
    expect(stage.prompt).toContain("alarm-troubleshoot-closed");
    expect(stage.prompt).toContain(h.runner);
    expect(stage.prompt).not.toContain("node scripts/bamboo/bamboo-alert-runner.mjs");
    expect(stage.prompt).toContain(h.resultDirectory);
    expect(stage.prompt).toContain("Bamboo 项目任务记忆检查");
    expect(stage.prompt).toContain("om_original");
    expect(stage.prompt).not.toContain("fixture-secret");
  });

  it("never treats an assistant completion message as successful physical verification", async () => {
    const h = await harness();
    await expect(publicLoop.executeBambooPublicClosedLoop(h.input)).rejects.toBeInstanceOf(
      AlertTroubleshooterPendingError,
    );
    expect(
      JSON.parse(await readFile(path.join(h.resultDirectory, "work-items-123.json"), "utf8")),
    ).toEqual({ original_claim: "fixture-original" });
  });

  it.each([
    { ...singleAudit(), ready_to_report_complete: false, blockers: ["notification_incomplete"] },
    { ...singleAudit(), result_id: "999" },
    { ...singleAudit(), ready_to_report_complete: "true" },
  ])("rejects not-ready or wrong-scope single artifacts", async (audit) => {
    const h = await harness();
    await writeAudit(h.resultDirectory, "single-summary.json", audit);
    await expect(publicLoop.executeBambooPublicClosedLoop(h.input)).rejects.toBeInstanceOf(
      AlertTroubleshooterPendingError,
    );
  });

  it("continues the original parent with resume instructions and original work items", async () => {
    const h = await harness();
    h.input.item.agentId = "original-parent";
    await writeAudit(h.resultDirectory, "single-summary.json", singleAudit());
    await publicLoop.executeBambooPublicClosedLoop(h.input);
    expect(h.launchAgent).not.toHaveBeenCalled();
    expect(h.continueAgent).toHaveBeenCalledWith(
      "original-parent",
      expect.objectContaining({
        stage: "parent_orchestration",
        prompt: expect.stringContaining("resume-auto-orchestration"),
      }),
    );
    const prompt = h.continueAgent.mock.calls[0]?.[1]?.prompt;
    expect(prompt).toContain("work-items-123.json");
    expect(prompt).toContain("review-mode");
    const env = h.continueAgent.mock.calls[0]?.[1]?.env;
    expect(env).toMatchObject({
      FEISHU_BOT_APP_ID: "selected-app",
      FEISHU_BOT_APP_SECRET: "fixture-secret",
      HOME: process.env.HOME,
    });
    expect(env?.PATH?.split(path.delimiter)[0]).toBe(path.join(h.cwd, "bin"));
    expect(env).not.toHaveProperty("ELECTRON_RUN_AS_NODE");
    expect(env).not.toHaveProperty("PASEO_MANAGED_CLAUDE_API_KEY");
    expect(prompt).not.toContain("fixture-secret");
  });

  it.each(["prepare.json", "work-items-123.json"])(
    "launches a replacement single parent only to resume original %s when Agent ID is absent",
    async (artifact) => {
      const h = await harness();
      const workItemsFile = path.join(h.resultDirectory, "work-items-123.json");
      if (artifact === "prepare.json") {
        await rm(workItemsFile);
        await writeAudit(h.resultDirectory, artifact, { workItems: [{ result_id: "123" }] });
        h.launchAgent.mockImplementationOnce(async () => {
          await writeFile(workItemsFile, JSON.stringify({ original_claim: "fixture-original" }));
          return { agentId: "replacement-parent", lastMessage: "Resumed original prepare" };
        });
      }
      await writeAudit(h.resultDirectory, "single-summary.json", singleAudit());
      await publicLoop.executeBambooPublicClosedLoop(h.input);
      expect(h.continueAgent).not.toHaveBeenCalled();
      const prompt = h.launchAgent.mock.calls[0]?.[0].prompt;
      expect(prompt).toContain("resume-auto-orchestration");
      expect(prompt).toContain(path.join(h.resultDirectory, artifact));
      expect(prompt).toContain("Do not run prepare-single-alert");
    },
  );

  it("allows a genuinely new single parent to prepare only when no original claim artifacts exist", async () => {
    const h = await harness();
    await rm(path.join(h.resultDirectory, "work-items-123.json"));
    await expect(publicLoop.executeBambooPublicClosedLoop(h.input)).rejects.toThrow(
      "verification failed",
    );
    expect(h.launchAgent.mock.calls[0]?.[0].prompt).toContain("For a new request only");
    expect(h.launchAgent.mock.calls[0]?.[0].prompt).not.toContain(
      "Original single claim artifacts exist",
    );
  });

  it("consumes a real original scan plan without another groups scan", async () => {
    const h = await harness("batch");
    const scanOutputFile = path.join(h.cwd, ".tmp/original-scan.json");
    await writeAudit(path.dirname(scanOutputFile), path.basename(scanOutputFile), {
      troubleshoot: { rounds: [{ prepare: { model_result_dir: h.resultDirectory } }] },
      next_action: "dispatch_required",
    });
    (h.input.record.extra!.paseoWorkflow as Record<string, unknown>).scanOutputFile =
      scanOutputFile;
    await writeAudit(h.resultDirectory, "run-report.json", {
      kind: "bamboo_alert_run_report",
      ready_to_report_complete: true,
      ready_to_report_complete_reason: "Verified directory",
      blockers: [],
      scan: { groups: [{ scan_status: "succeeded" }] },
      metrics: { claimed: 1 },
      artifact_consistency: { status: "verified" },
      audit_files: { close: ["close-123.json"] },
    });
    await writeAudit(h.resultDirectory, "run-summary.json", {
      ready_to_report_complete: true,
      final_drain: { ready_to_report_complete: true },
    });
    const result = await publicLoop.executeBambooPublicClosedLoop(h.input);
    expect(result.report).toMatchObject({ readyToReportComplete: true, metrics: { claimed: 1 } });
    const stage = h.launchAgent.mock.calls[0]?.[0] as unknown as { prompt: string };
    expect(stage.prompt).toContain(scanOutputFile);
    expect(stage.prompt).toContain("alarms-troubleshoot-closed");
    expect(stage.prompt).toContain("Do not run groups-scan-and-troubleshoot");
  });

  it("requires physical final drain even when batch run-report claims ready", async () => {
    const h = await harness("batch");
    await writeAudit(h.resultDirectory, "run-report.json", { ready_to_report_complete: true });
    await writeAudit(h.resultDirectory, "run-summary.json", {
      ready_to_report_complete: true,
      final_drain: { ready_to_report_complete: false },
      blockers: [{ code: "processing_remaining" }],
    });
    await expect(publicLoop.executeBambooPublicClosedLoop(h.input)).rejects.toThrow(
      "processing_remaining",
    );
  });

  it("uses original directory preflight scope after config changes without a group scan", async () => {
    const h = await harness("batch");
    h.input.config = {
      ...CONFIG,
      attributionRecordRoot: "https://example.com/wiki/changed-directory",
      troubleshootingSopDoc: "https://example.com/wiki/changed-sop",
      chats: [{ chatId: "oc_changed" }],
      dateLookbackDays: 9,
    };
    await writeAudit(h.resultDirectory, "run-report.json", { ready_to_report_complete: true });
    await writeAudit(h.resultDirectory, "run-summary.json", {
      ready_to_report_complete: true,
      final_drain: { ready_to_report_complete: true },
    });
    await publicLoop.executeBambooPublicClosedLoop(h.input);
    expect(h.launchAgent.mock.calls[0]?.[0].prompt).toContain(
      "prepare-auto-troubleshoot preflight",
    );
    const prompt = h.launchAgent.mock.calls[0]![0].prompt;
    expect(prompt).toContain(CONFIG.attributionRecordRoot);
    expect(prompt).toContain(CONFIG.troubleshootingSopDoc);
    expect(prompt).not.toContain("changed-directory");
    expect(prompt).not.toContain("changed-sop");
    expect(prompt).not.toContain("Run the original public group scan once");
    const receipt = JSON.parse(
      (await readFile(path.join(h.cwd, "host-verification.jsonl"), "utf8")).split("\n")[0]!,
    );
    expect(receipt.args.slice(0, 3)).toEqual([
      "final-drain-check",
      "--scan-dir-url",
      CONFIG.attributionRecordRoot,
    ]);
  });

  it("recovers a missing scan stdout from the original checkpoint without another group scan", async () => {
    const h = await harness("batch");
    (h.input.record.extra!.paseoWorkflow as Record<string, unknown>).scanOutputFile = path.join(
      h.cwd,
      "missing-plan.json",
    );
    await writeAudit(h.resultDirectory, "auto-orchestrator-state.json", {
      next_action: "dispatch_required",
    });
    await expect(publicLoop.executeBambooPublicClosedLoop(h.input)).rejects.toThrow(
      "verification failed",
    );
    const prompt = h.launchAgent.mock.calls[0]?.[0].prompt;
    expect(prompt).toContain("resume-auto-orchestration");
    expect(prompt).toContain("Do not run groups-scan-and-troubleshoot");
  });

  it("refuses to reprepare if persistent workflow metadata is missing", async () => {
    const h = await harness();
    delete h.input.record.extra?.paseoWorkflow;
    await expect(publicLoop.executeBambooPublicClosedLoop(h.input)).rejects.toThrow(
      "paseoWorkflow",
    );
    expect(h.launchAgent).not.toHaveBeenCalled();
  });

  it("returns not-ready notification reasons without marking persistence handled", async () => {
    const h = await harness();
    await writeAudit(h.resultDirectory, "single-summary.json", {
      ...singleAudit(),
      ready_to_report_complete: false,
      blockers: ["notification_incomplete"],
      notification_close: {
        success: false,
        card_update_status: "pending",
        card_update_reason: "Authority read denied",
      },
    });
    await expect(publicLoop.executeBambooPublicClosedLoop(h.input)).rejects.toThrow(
      "Authority read denied",
    );
  });

  it.each(["single", "batch"] as const)(
    "retains structured permission failures from the authoritative %s audit",
    async (mode) => {
      const h = await harness(mode);
      const audit = {
        ...singleAudit(),
        ready_to_report_complete: false,
        notification_close: { success: false, error: "缺少 im:message:send_as_bot 权限" },
      };
      await writeAudit(
        h.resultDirectory,
        mode === "single" ? "single-summary.json" : "run-report.json",
        audit,
      );
      if (mode === "batch") {
        await writeAudit(h.resultDirectory, "run-summary.json", {
          ready_to_report_complete: true,
          final_drain: { ready_to_report_complete: true },
        });
      }
      const failure = await publicLoop
        .executeBambooPublicClosedLoop(h.input)
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(BambooClosedLoopAuditPendingError);
      expect((failure as BambooClosedLoopAuditPendingError).audit).toEqual(audit);
      expect(classifyBambooFailureCategory(failure, (failure as Error).message)).toBe(
        "authorization",
      );
    },
  );

  it("rejects corrupt JSON even if the parent claims it finished", async () => {
    const h = await harness();
    await writeFile(
      path.join(h.resultDirectory, "single-summary.json"),
      '{"ready_to_report_complete":',
    );
    await expect(publicLoop.executeBambooPublicClosedLoop(h.input)).rejects.toThrow(
      "verification failed",
    );
  });

  it("rejects a single audit that claims ready with failed business or notification close", async () => {
    const h = await harness();
    await writeAudit(h.resultDirectory, "single-summary.json", {
      ...singleAudit(),
      notification_close: { success: false, card_update_reason: "Pending authority" },
    });
    await expect(publicLoop.executeBambooPublicClosedLoop(h.input)).rejects.toThrow(
      "Pending authority",
    );
  });

  it("rejects a physical audit from another original result directory", async () => {
    const h = await harness();
    await writeAudit(h.resultDirectory, "single-summary.json", {
      ...singleAudit(),
      result_dir: path.join(h.cwd, "different-claim"),
    });
    await expect(publicLoop.executeBambooPublicClosedLoop(h.input)).rejects.toThrow(
      "scope mismatch",
    );
  });

  it("rejects conflicting record result id and original Bamboo URL before launch", async () => {
    const h = await harness();
    h.input.record.bambooUrl = "https://bamboo.bytedance.net/result?id=999";
    await expect(publicLoop.executeBambooPublicClosedLoop(h.input)).rejects.toThrow(
      "scope mismatch",
    );
    expect(h.launchAgent).not.toHaveBeenCalled();
  });

  it("requires both batch drain ready flags even when run-report claims ready", async () => {
    const h = await harness("batch");
    await writeAudit(h.resultDirectory, "run-report.json", { ready_to_report_complete: true });
    await writeAudit(h.resultDirectory, "run-summary.json", {
      ready_to_report_complete: false,
      final_drain: { ready_to_report_complete: true },
      blockers: ["unfinished_records"],
    });
    await expect(publicLoop.executeBambooPublicClosedLoop(h.input)).rejects.toThrow(
      "unfinished_records",
    );
  });

  it("recovers host_error from the original checkpoint, never preparing or scanning again", async () => {
    const h = await harness("batch");
    const scanOutputFile = path.join(h.cwd, ".tmp/group-scan.json");
    (h.input.record.extra!.paseoWorkflow as Record<string, unknown>).scanOutputFile =
      scanOutputFile;
    await writeAudit(path.dirname(scanOutputFile), path.basename(scanOutputFile), {
      host_error: "subprocess failed after claim",
    });
    await writeAudit(h.resultDirectory, "auto-orchestrator-state.json", {
      next_action: "dispatch_required",
    });
    await expect(publicLoop.executeBambooPublicClosedLoop(h.input)).rejects.toThrow(
      "verification failed",
    );
    expect(h.launchAgent.mock.calls[0]?.[0].prompt).toContain("resume-auto-orchestration");
    expect(h.launchAgent.mock.calls[0]?.[0].prompt).toContain(
      "Do not run groups-scan-and-troubleshoot",
    );
  });

  it.each(["missing", "host_error"])(
    "replays exact original scope after config changes with %s stdout and no checkpoint",
    async (output) => {
      const h = await harness("batch");
      const workflow = h.input.record.extra!.paseoWorkflow as Record<string, unknown>;
      const scanOutputFile = path.join(h.cwd, ".tmp/group-scan.json");
      workflow.scanOutputFile = scanOutputFile;
      workflow.scanWindow = {
        start: "2026-12-01T23:59:30Z",
        end: "2026-12-02T00:30:00Z",
      };
      if (output === "host_error") {
        await writeAudit(path.dirname(scanOutputFile), path.basename(scanOutputFile), {
          host_error: "subprocess failed before producing a plan",
        });
      }
      h.input.config = {
        ...CONFIG,
        chats: [{ chatId: "oc_changed" }],
        attributionRecordRoot: "https://example.com/wiki/changed-directory",
        troubleshootingSopDoc: "https://example.com/wiki/changed-sop",
        dateLookbackDays: 9,
      };
      await writeAudit(h.resultDirectory, "run-report.json", { ready_to_report_complete: true });
      await writeAudit(h.resultDirectory, "run-summary.json", {
        ready_to_report_complete: true,
        final_drain: { ready_to_report_complete: true },
      });
      await publicLoop.executeBambooPublicClosedLoop(h.input);
      const prompt = h.launchAgent.mock.calls[0]?.[0].prompt;
      expect(prompt).toContain("Run the original public group scan once");
      const args = publicLoop.buildBambooGroupScanArgs({
        config: CONFIG,
        window: {
          start: new Date("2026-12-01T23:59:30Z"),
          end: new Date("2026-12-02T00:30:00Z"),
        },
        resultDirectory: h.resultDirectory,
        dateKeys: ["20261120", "20261119", "20261118"],
      });
      expect(prompt).toContain(args.map((arg) => `'${arg}'`).join(" "));
      expect(prompt).not.toContain("oc_changed");
      expect(prompt).not.toContain("changed-sop");
      expect(prompt).not.toContain("changed-directory");
      expect(prompt).toContain("'--scan-minutes' '30.5'");
      expect(prompt).toContain("'--end-time' '2026-12-02T00:30:00.000Z'");
      expect(prompt).toContain(
        "'--date-key' '20261120' '--date-key' '20261119' '--date-key' '20261118'",
      );
      expect(prompt).toContain(h.resultDirectory);
      const receipt = JSON.parse(
        (await readFile(path.join(h.cwd, "host-verification.jsonl"), "utf8")).split("\n")[0]!,
      );
      expect(receipt.args.slice(0, 9)).toEqual([
        "final-drain-check",
        "--scan-dir-url",
        CONFIG.attributionRecordRoot,
        "--date-key",
        "20261120",
        "--date-key",
        "20261119",
        "--date-key",
        "20261118",
      ]);
    },
  );

  it("does not guess a scan window for a never-executed original group scan", async () => {
    const h = await harness("batch");
    (h.input.record.extra!.paseoWorkflow as Record<string, unknown>).scanOutputFile = path.join(
      h.cwd,
      "missing-plan.json",
    );
    await expect(publicLoop.executeBambooPublicClosedLoop(h.input)).rejects.toThrow("scanWindow");
    expect(h.launchAgent).not.toHaveBeenCalled();
  });

  it.each(["missing", "host_error", "directory"])(
    "keeps an old batch missing explicit original inputs and real refs pending (%s)",
    async (kind) => {
      const h = await harness("batch");
      const workflow = h.input.record.extra!.paseoWorkflow as Record<string, unknown>;
      delete workflow.scanInputs;
      workflow.scanWindow = {
        start: "2026-12-01T23:59:30Z",
        end: "2026-12-02T00:30:00Z",
      };
      if (kind !== "directory") {
        const scanOutputFile = path.join(h.cwd, ".tmp/missing-original-plan.json");
        workflow.scanOutputFile = scanOutputFile;
        if (kind === "host_error")
          await writeAudit(path.dirname(scanOutputFile), path.basename(scanOutputFile), {
            host_error: "No original plan",
          });
      }
      h.input.config = {
        ...CONFIG,
        chats: [{ chatId: "oc_changed" }],
        troubleshootingSopDoc: "https://example.com/wiki/changed-sop",
      };
      await expect(publicLoop.executeBambooPublicClosedLoop(h.input)).rejects.toThrow(
        "original paseoWorkflow.scanInputs",
      );
      expect(h.launchAgent).not.toHaveBeenCalled();
      expect(h.continueAgent).not.toHaveBeenCalled();
      await expect(readFile(path.join(h.cwd, "host-verification.jsonl"))).rejects.toThrow();
    },
  );

  it.each(["plan", "checkpoint-missing", "checkpoint-host_error", "directory-checkpoint"])(
    "preserves real %s recovery for old batches without explicit original inputs",
    async (kind) => {
      const h = await harness("batch");
      const workflow = h.input.record.extra!.paseoWorkflow as Record<string, unknown>;
      delete workflow.scanInputs;
      if (kind !== "directory-checkpoint") {
        const scanOutputFile = path.join(h.cwd, ".tmp/original-plan.json");
        workflow.scanOutputFile = scanOutputFile;
        if (kind === "plan")
          await writeAudit(path.dirname(scanOutputFile), path.basename(scanOutputFile), {
            prepare_file: "original-prepare.json",
            dispatch_plan: [{ result_id: "123" }],
          });
        if (kind === "checkpoint-host_error")
          await writeAudit(path.dirname(scanOutputFile), path.basename(scanOutputFile), {
            host_error: "Original subprocess failed",
          });
      }
      if (kind !== "plan")
        await writeAudit(h.resultDirectory, "auto-orchestrator-state.json", {
          next_action: "dispatch_required",
        });
      h.input.config = {
        ...CONFIG,
        chats: [{ chatId: "oc_changed" }],
        troubleshootingSopDoc: "https://example.com/wiki/changed-sop",
      };
      await writeAudit(h.resultDirectory, "run-report.json", { ready_to_report_complete: true });
      await writeAudit(h.resultDirectory, "run-summary.json", {
        ready_to_report_complete: true,
        final_drain: { ready_to_report_complete: true },
      });
      const result = await publicLoop.executeBambooPublicClosedLoop(h.input);
      expect(result.completion.status).toBe("succeeded");
      const prompt = h.launchAgent.mock.calls[0]![0].prompt;
      expect(prompt).toContain("Do not run groups-scan-and-troubleshoot");
      expect(prompt).toContain("resume-auto-orchestration");
      expect(prompt).not.toContain("Run the original public group scan once");
      expect(prompt).not.toContain("oc_changed");
      expect(prompt).not.toContain("changed-sop");
    },
  );

  it("runs host single verification after the parent with original work items, cwd and inherited env", async () => {
    const h = await harness();
    vi.stubEnv("BYTEDCLI_CONFIG_DIR", path.join(h.cwd, "auth"));
    vi.stubEnv("BASH_ENV", "/unsafe/startup");
    h.input.commandEnvironment = { FEISHU_BOT_APP_ID: "selected-app", ELECTRON_RUN_AS_NODE: "1" };
    h.launchAgent.mockImplementationOnce(async () => {
      await writeAudit(h.resultDirectory, "single-summary.json", singleAudit());
      return { agentId: "parent-1", lastMessage: "Forged ready" };
    });
    await publicLoop.executeBambooPublicClosedLoop(h.input);
    const calls = (await readFile(path.join(h.cwd, "host-verification.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      cwd: h.cwd,
      node: "node",
      bot: "selected-app",
      home: process.env.HOME,
      auth: process.env.BYTEDCLI_CONFIG_DIR,
    });
    expect(calls[0]).not.toHaveProperty("electron");
    expect(calls[0]).not.toHaveProperty("bashEnv");
    expect(calls[0].args).toEqual([
      "verify-single-alert",
      "--result-id",
      "123",
      "--work-items-file",
      path.join(h.resultDirectory, "work-items-123.json"),
      "--result-dir",
      h.resultDirectory,
      "--output-file",
      path.join(h.resultDirectory, "single-summary.json"),
    ]);
    expect(h.launchAgent.mock.calls[0]?.[0].env).toMatchObject({
      HOME: process.env.HOME,
      BYTEDCLI_CONFIG_DIR: process.env.BYTEDCLI_CONFIG_DIR,
    });
    expect(h.launchAgent.mock.calls[0]?.[0].env).not.toHaveProperty("BASH_ENV");
  });

  it("keeps the parent and host verifier isolated from unrelated daemon credentials", async () => {
    vi.stubEnv("LARKSUITE_CLI_USER_ACCESS_TOKEN", "unrelated-user-token");
    vi.stubEnv("LARKSUITE_CLI_APP_ID", "unrelated-app");
    const h = await harness();
    delete h.input.commandEnvironment!.LARKSUITE_CLI_USER_ACCESS_TOKEN;
    delete h.input.commandEnvironment!.LARKSUITE_CLI_APP_ID;
    h.input.commandEnvironment!.PASEO_BAMBOO_BYTEDCLI_PROFILE = "paseo-bamboo-selected";
    h.launchAgent.mockImplementationOnce(async () => {
      await writeAudit(h.resultDirectory, "single-summary.json", singleAudit());
      return { agentId: "parent-1", lastMessage: "Done" };
    });
    await publicLoop.executeBambooPublicClosedLoop(h.input);
    const env = h.launchAgent.mock.calls[0]![0].env!;
    expect(env.LARKSUITE_CLI_USER_ACCESS_TOKEN).toBe("");
    expect(env.LARKSUITE_CLI_APP_ID).toBe("");
    expect(env.FEISHU_BOT_APP_ID).toBe("selected-app");
    const verification = JSON.parse(
      (await readFile(path.join(h.cwd, "host-verification.jsonl"), "utf8")).trim(),
    );
    expect(verification).not.toHaveProperty("legacyUserToken");
  });

  it.each(["single", "batch"] as const)(
    "rejects parent-forged ready %s JSON when the host runner fails",
    async (mode) => {
      const h = await harness(mode);
      const file = mode === "single" ? "single-summary.json" : "run-report.json";
      await writeAudit(h.resultDirectory, file, singleAudit());
      if (mode === "batch")
        await writeAudit(h.resultDirectory, "run-summary.json", {
          ready_to_report_complete: true,
          final_drain: { ready_to_report_complete: true },
        });
      await writeFile(h.runner, 'throw new Error("Authoritative read denied");');
      await expect(publicLoop.executeBambooPublicClosedLoop(h.input)).rejects.toThrow(
        "verification failed",
      );
    },
  );

  it("uses the host verification result instead of the parent-forged single summary", async () => {
    const h = await harness();
    await writeAudit(h.resultDirectory, "single-summary.json", {
      ...singleAudit(),
      ready_to_report_complete: false,
      blockers: ["upstream_target_still_processing"],
    });
    await writeFile(
      path.join(h.resultDirectory, "single-summary.json"),
      JSON.stringify(singleAudit()),
    );
    await expect(publicLoop.executeBambooPublicClosedLoop(h.input)).rejects.toThrow(
      "upstream_target_still_processing",
    );
  });

  it("rejects a no-op host runner that leaves parent-forged ready JSON untouched", async () => {
    const h = await harness();
    await writeAudit(h.resultDirectory, "single-summary.json", singleAudit());
    await writeFile(h.runner, "export {};");
    await expect(publicLoop.executeBambooPublicClosedLoop(h.input)).rejects.toThrow(
      "verification failed",
    );
  });

  it("runs only host final-drain-check then render-run-report using original directory dates", async () => {
    const h = await harness("batch");
    await writeAudit(h.resultDirectory, "run-summary.json", {
      ready_to_report_complete: true,
      final_drain: { ready_to_report_complete: true },
    });
    await writeAudit(h.resultDirectory, "run-report.json", { ready_to_report_complete: true });
    await publicLoop.executeBambooPublicClosedLoop(h.input);
    const calls = (await readFile(path.join(h.cwd, "host-verification.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(calls.map((call) => call.args)).toEqual([
      [
        "final-drain-check",
        "--scan-dir-url",
        CONFIG.attributionRecordRoot,
        "--date-key",
        "20261120",
        "--date-key",
        "20261119",
        "--date-key",
        "20261118",
        "--work-items-file",
        path.join(h.resultDirectory, "work-items.json"),
        "--result-dir",
        h.resultDirectory,
        "--output-file",
        path.join(h.resultDirectory, "run-summary.json"),
      ],
      [
        "render-run-report",
        "--run-summary-file",
        path.join(h.resultDirectory, "run-summary.json"),
        "--output-file",
        path.join(h.resultDirectory, "run-report.json"),
      ],
    ]);
    const prompt = h.launchAgent.mock.calls[0]?.[0].prompt;
    expect(prompt).toContain(
      "'--date-key' '20261120' '--date-key' '20261119' '--date-key' '20261118'",
    );
    expect(prompt).toContain("prepare and drain");
  });

  it("rejects parent-forged batch ready when the host final drain finds unfinished records", async () => {
    const h = await harness("batch");
    await writeAudit(h.resultDirectory, "run-summary.json", {
      ready_to_report_complete: false,
      final_drain: { ready_to_report_complete: false },
      blockers: ["upstream_processing_remaining"],
    });
    await writeFile(
      path.join(h.resultDirectory, "run-summary.json"),
      JSON.stringify({
        ready_to_report_complete: true,
        final_drain: { ready_to_report_complete: true },
      }),
    );
    await writeAudit(h.resultDirectory, "run-report.json", { ready_to_report_complete: true });
    await expect(publicLoop.executeBambooPublicClosedLoop(h.input)).rejects.toThrow(
      "upstream_processing_remaining",
    );
  });

  it("rejects a forged ready batch report when host report rendering fails", async () => {
    const h = await harness("batch");
    await writeAudit(h.resultDirectory, "run-summary.json", {
      ready_to_report_complete: true,
      final_drain: { ready_to_report_complete: true },
    });
    await writeAudit(h.resultDirectory, "run-report.json", { ready_to_report_complete: true });
    await rm(path.join(h.resultDirectory, "run-report.json.fixture.json"));
    await expect(publicLoop.executeBambooPublicClosedLoop(h.input)).rejects.toThrow(
      "render-run-report",
    );
  });

  it("never recreates missing original work items for host acceptance", async () => {
    const h = await harness();
    await writeAudit(h.resultDirectory, "single-summary.json", singleAudit());
    const original = path.join(h.resultDirectory, "work-items-123.json");
    await rm(original);
    await expect(publicLoop.executeBambooPublicClosedLoop(h.input)).rejects.toThrow(
      "verification failed",
    );
    await expect(readFile(original)).rejects.toThrow();
    await expect(readFile(path.join(h.cwd, "host-verification.jsonl"))).rejects.toThrow();
  });

  it.each(["123.json", "123.review.json", "close-123.json"])(
    "refuses host upstream rechecks when required single artifact %s is missing",
    async (name) => {
      const h = await harness();
      await writeAudit(h.resultDirectory, "single-summary.json", singleAudit());
      await rm(path.join(h.resultDirectory, name));
      await expect(publicLoop.executeBambooPublicClosedLoop(h.input)).rejects.toThrow(name);
      await expect(readFile(path.join(h.cwd, "host-verification.jsonl"))).rejects.toThrow();
    },
  );

  it("refuses batch upstream rechecks when original work items are missing", async () => {
    const h = await harness("batch");
    await writeAudit(h.resultDirectory, "run-summary.json", {
      ready_to_report_complete: true,
      final_drain: { ready_to_report_complete: true },
    });
    await writeAudit(h.resultDirectory, "run-report.json", { ready_to_report_complete: true });
    await rm(path.join(h.resultDirectory, "work-items.json"));
    await expect(publicLoop.executeBambooPublicClosedLoop(h.input)).rejects.toThrow(
      "work-items.json",
    );
    await expect(readFile(path.join(h.cwd, "host-verification.jsonl"))).rejects.toThrow();
  });

  it("fails closed before parent launch when directory dates were not persisted", async () => {
    const h = await harness("batch");
    delete (h.input.record.extra!.paseoWorkflow as Record<string, unknown>).dateKeys;
    await expect(publicLoop.executeBambooPublicClosedLoop(h.input)).rejects.toThrow("dateKeys");
    expect(h.launchAgent).not.toHaveBeenCalled();
  });

  it.each(["pending", "not_support"])(
    "does not accept single ready with unsupported upstream status %s",
    async (status) => {
      const h = await harness();
      await writeAudit(h.resultDirectory, "single-summary.json", { ...singleAudit(), status });
      await expect(publicLoop.executeBambooPublicClosedLoop(h.input)).rejects.toThrow(
        "not succeeded",
      );
    },
  );
});
