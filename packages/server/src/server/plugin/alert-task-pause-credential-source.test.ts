import { execFile } from "node:child_process";
import { createWriteStream, type WriteStream } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import {
  AlertTroubleshooterConfigSchema,
  type AlertTaskAuthBinding,
  type PluginAppState,
} from "@getpaseo/protocol/messages";
import { PluginService } from "./plugin-service.js";
import type { PluginAppRuntime } from "./plugin-app-runtime-types.js";
import { ProjectAlertTroubleshooterManager } from "./alert-troubleshooter-manager.js";
import {
  AlertTroubleshooterQueueStore,
  type AlertTroubleshooterQueueItem,
} from "./alert-troubleshooter-queue-store.js";
import { BambooBotCredentialResolver } from "./bamboo-bot-credential-resolver.js";
import { BambooBotCredentialStore } from "./bamboo-bot-credential-store.js";
import { LarkChannelStore } from "../channels/lark/lark-channel-store.js";
import { McpStore } from "../mcp/mcp-store.js";
import { SkillStore } from "../skill/skill-store.js";
import { writePrivateFileAtomic } from "../private-files.js";
import { createTestLogger } from "../../test-utils/test-logger.js";

const runFile = promisify(execFile);
type Source = "existing" | "custom";
type Change = "app" | "secret" | "deleted" | "roundtrip";
interface Event {
  event: string;
  appId?: string | null;
  read?: number;
}

function assertPausedTask(
  paused: AlertTroubleshooterQueueItem | null,
  original: AlertTroubleshooterQueueItem,
) {
  expect(paused?.status).toBe("paused");
  expect(paused?.attempts).toBe(1);
  expect(paused?.agentId).toBe("original-agent");
  expect(paused?.originalAuth).toEqual(original.originalAuth);
  expect(paused?.originalResources).toEqual(original.originalResources);
}

async function assertCredentialChange(input: {
  events: Event[];
  change: Change;
  boundary: "configuration" | "queue";
  source: Source;
  resolver: BambooBotCredentialResolver;
  config: Parameters<BambooBotCredentialResolver["taskAuthBinding"]>[0];
  originalAuth: AlertTaskAuthBinding;
}) {
  const { events, change, boundary, source, resolver, config, originalAuth } = input;
  let appId: string | null = "app-a";
  if (change === "deleted") appId = null;
  else if (change === "app") appId = "app-b";
  expect(events).toEqual([
    { event: "configuration-read", read: 1 },
    { event: "identity-proved", appId: "app-a" },
    { event: "configuration-read", read: 2 },
    ...(boundary === "queue" ? [{ event: "queue-read-open" }] : []),
    { event: "credential-switch-completed", appId },
  ]);
  if (change !== "deleted" && !(source === "custom" && change === "app")) {
    const current = await resolver.taskAuthBinding(config);
    expect(current.credentialRevision).not.toBe(originalAuth.credentialRevision);
  }
}

async function pauseFixture(
  source: Source,
  change?: Change,
  boundary: "configuration" | "queue" = "configuration",
  unavailable?: "proof-port" | "custom-owner" | "credential",
) {
  const home = await mkdtemp(path.join(os.tmpdir(), "task-pause-credential-source-"));
  const logger = createTestLogger();
  let manager: ProjectAlertTroubleshooterManager | undefined;
  let queueWriter: WriteStream | undefined;
  let queueChange: Promise<void> | undefined;
  try {
    const channel = await LarkChannelStore.open({ paseoHome: home, logger });
    const bot = await channel.configure({ appId: "app-a", appSecret: "isolated-fixture-a" });
    const custom = new BambooBotCredentialStore(home);
    await custom.configure({
      credentialId: "credential",
      appId: "app-a",
      appSecret: "isolated-fixture-a",
    });
    const resolver = new BambooBotCredentialResolver(
      channel,
      unavailable === "custom-owner" ? { get: custom.get.bind(custom) } : custom,
    );
    const config = AlertTroubleshooterConfigSchema.parse({
      bot:
        source === "existing"
          ? { kind: "existing", botId: bot.id }
          : { kind: "custom", credentialId: "credential", appId: "app-a" },
      chats: [{ chatId: "chat" }],
      attributionRecordRoot: "https://example.feishu.cn/wiki/current",
      troubleshootingSopDoc: "https://example.feishu.cn/wiki/sop",
      schedule: { enabled: false },
    });
    const originalAuth = {
      ...(await resolver.taskAuthBinding(config)),
      source: "task_creation" as const,
    };
    const originalWiki = "https://example.feishu.cn/wiki/original";
    const events: Event[] = [];
    const writes: Array<{ appId: string | null; wiki: string; recordId: string }> = [];
    const cancelled: string[] = [];
    const switchCredential = async () => {
      if (source === "existing") {
        if (change === "deleted") await channel.deleteBot(bot.id);
        else {
          await channel.configure({
            botId: bot.id,
            appId: change === "secret" ? "app-a" : "app-b",
            appSecret: "isolated-fixture-b",
          });
          if (change === "roundtrip") {
            await channel.configure({
              botId: bot.id,
              appId: "app-a",
              appSecret: "isolated-fixture-a",
            });
          }
        }
      } else if (change === "deleted") await custom.delete("credential");
      else {
        await custom.configure({
          credentialId: "credential",
          appId: change === "secret" ? "app-a" : "app-b",
          appSecret: "isolated-fixture-b",
        });
        if (change === "roundtrip") {
          await custom.configure({
            credentialId: "credential",
            appId: "app-a",
            appSecret: "isolated-fixture-a",
          });
        }
      }
      const appId =
        source === "existing"
          ? channel.getBot(bot.id)?.config.appId
          : (await custom.get("credential"))?.appId;
      events.push({ event: "credential-switch-completed", appId: appId ?? null });
    };
    let configReads = 0;
    const state: PluginAppState = {
      pluginId: "plugin",
      appId: "app",
      projectId: "project",
      defaultAgent: { provider: "codex", model: "gpt-5.6" },
      knowledge: "",
      data: { config },
      document: null,
      conversation: [],
      createdAt: "",
      updatedAt: "",
    };
    const unexpected = async (): Promise<never> => {
      throw new Error("unexpected non-pause port");
    };
    const queuePath = path.join(
      home,
      "projects",
      "project",
      "plugin-data",
      "plugin",
      "alert-queue.json",
    );
    let pausedPayload: string | undefined;
    const runtime: PluginAppRuntime = {
      get: async () => state,
      configure: unexpected,
      listProjects: async () => {
        events.push({ event: "configuration-read", read: ++configReads });
        if (configReads === 2 && change) {
          if (boundary === "configuration") await switchCredential();
          else {
            // A FIFO gates the actual queue parser, not a mocked read or store method.
            pausedPayload = await readFile(queuePath, "utf8");
            await rm(queuePath);
            await runFile("mkfifo", [queuePath]);
            queueWriter = createWriteStream(queuePath);
            const writer = queueWriter;
            queueChange = new Promise<void>((resolve, reject) => {
              writer.once("error", reject);
              writer.once("open", () => {
                events.push({ event: "queue-read-open" });
                void switchCredential().then(
                  () => writer.end(pausedPayload, resolve),
                  (error) => {
                    writer.end();
                    return reject(error);
                  },
                );
              });
            });
          }
        }
        return [state];
      },
      updateProject: unexpected,
      getHtmlPreview: unexpected,
      copyProject: unexpected,
      deleteProject: unexpected,
      generate: unexpected,
      submit: unexpected,
      getJob: unexpected,
      listJobs: unexpected,
      updateJob: unexpected,
      deleteJob: unexpected,
    };
    const service = new PluginService({
      paseoHome: home,
      logger,
      mcpStore: new McpStore({ paseoHome: home, logger }),
      skillStore: new SkillStore({ paseoHome: home, logger }),
      bundledMarketplacePaths: [],
    });
    await service.attachAppRuntime(runtime);
    const options: ConstructorParameters<typeof ProjectAlertTroubleshooterManager>[0] = {
      paseoHome: home,
      definition: {
        pluginId: "plugin",
        appId: "app",
        configDataKey: "config",
        runtimeDataKey: "runtime",
        logModule: "test",
        agentTitle: "test",
        labelKey: "test",
        parseConfig: (value) => AlertTroubleshooterConfigSchema.parse(value),
        matchesAlert: () => true,
        scanMessages: unexpected,
        buildDefaultPrompt: () => "",
        executeRecord: unexpected,
      },
      pluginService: service,
      projectRegistry: { get: unexpected },
      assistantStore: { get: () => null },
      teamStore: { get: () => null },
      recordStore: {
        upsertMessage: unexpected,
        listUnclaimed: unexpected,
        getRecord: unexpected,
        getRecordByUniqueId: unexpected,
        markRunning: unexpected,
        markSucceeded: unexpected,
        markFailed: unexpected,
        markPaused: async (input) => {
          events.push({ event: "markPaused" });
          const current = await resolver.taskAuthBinding(input.config);
          writes.push({
            appId: current.appId,
            wiki: input.config.attributionRecordRoot,
            recordId: input.recordId,
          });
        },
      },
      createAgent: unexpected,
      createProjectWorkspace: unexpected,
      logger,
      cancelAgent: async (agentId) => {
        cancelled.push(agentId);
      },
      resolveTaskAuthBinding: (input) => resolver.taskAuthBinding(input),
      resolveTaskAuthProof:
        unavailable === "proof-port"
          ? undefined
          : async (input) => {
              const proof = await resolver.taskAuthProof(input);
              events.push({ event: "identity-proved", appId: proof.binding.appId });
              expect(proof.binding).toEqual({ ...originalAuth, source: "current_config" });
              return proof;
            },
    };
    manager = new ProjectAlertTroubleshooterManager(options);
    const queue = new AlertTroubleshooterQueueStore(home, "plugin");
    const task = await queue.enqueue("project", {
      recordId: "record",
      trigger: "manual",
      originalAuth,
      originalResources: {
        attributionRecordRoot: { kind: "wiki", url: originalWiki, nodeToken: "original" },
      },
    });
    await queue.claimNext("project");
    await queue.attachAgent("project", task.id, "original-agent");
    if (unavailable === "credential") {
      if (source === "existing") await channel.deleteBot(bot.id);
      else await custom.delete("credential");
    }
    expect(await manager.pauseTasks("project", [task.id])).toEqual([task.id]);
    await queueChange;
    if (pausedPayload) await writePrivateFileAtomic(queuePath, pausedPayload);
    const paused = await queue.peek("project", task.id);
    assertPausedTask(paused, task);
    expect(cancelled).toEqual(["original-agent"]);
    expect(state.data.config).toEqual(config);
    expect(events.filter((event) => event.event === "markPaused")).toHaveLength(
      !change && !unavailable ? 1 : 0,
    );
    expect(writes).toEqual(
      !change && !unavailable ? [{ appId: "app-a", wiki: originalWiki, recordId: "record" }] : [],
    );
    if (change) {
      await assertCredentialChange({
        events,
        change,
        boundary,
        source,
        resolver,
        config,
        originalAuth,
      });
    }
    console.log(
      JSON.stringify({
        source,
        change: change ?? null,
        boundary,
        unavailable: unavailable ?? null,
        events,
        localPause: true,
        cancellationSettled: true,
        configUnchanged: true,
        writes: writes.length,
      }),
    );
  } finally {
    queueWriter?.destroy();
    await manager?.stop();
    await rm(home, { recursive: true, force: true });
  }
}

it("suppresses a pause sink after real existing-Bot credentials switch across guarded configuration revalidation", async () => {
  await pauseFixture("existing", "app");
});

it.each([
  ["existing", "secret"],
  ["existing", "deleted"],
  ["existing", "roundtrip"],
  ["custom", "app"],
  ["custom", "secret"],
  ["custom", "deleted"],
  ["custom", "roundtrip"],
] as const)(
  "suppresses %s credential %s committed during final configuration read",
  async (source, change) => {
    await pauseFixture(source, change);
  },
);

it.skipIf(process.platform === "win32").each(["existing", "custom"] as const)(
  "suppresses %s credentials committed while the actual final queue read is open",
  async (source) => {
    await pauseFixture(source, "secret", "queue");
  },
);

it.each(["existing", "custom"] as const)(
  "writes a stable %s credential pause only to the original Wiki",
  async (source) => {
    await pauseFixture(source);
  },
);

it.each([
  ["existing", "proof-port"],
  ["custom", "custom-owner"],
  ["existing", "credential"],
  ["custom", "credential"],
] as const)(
  "settles local pause and cancellation with unavailable %s %s",
  async (source, unavailable) => {
    await pauseFixture(source, undefined, "configuration", unavailable);
  },
);
