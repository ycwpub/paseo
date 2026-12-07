import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import {
  AlertTroubleshooterConfigSchema,
  type AlertTaskAuthBinding,
  type AlertTroubleshooterConfig,
  type PluginAppState,
} from "@getpaseo/protocol/messages";
import { ProjectAlertTroubleshooterManager } from "./alert-troubleshooter-manager.js";
import { AlertTroubleshooterQueueStore } from "./alert-troubleshooter-queue-store.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { PluginService } from "./plugin-service.js";
import type { PluginAppRuntime } from "./plugin-app-runtime-types.js";
import { McpStore } from "../mcp/mcp-store.js";
import { SkillStore } from "../skill/skill-store.js";

const binding: AlertTaskAuthBinding = {
  source: "current_config",
  appId: "app-a",
  botId: "bot-a",
  botSource: "existing",
  credentialId: null,
  channel: "bot",
  bytedcliProfile: "profile-a",
  larkCliProfile: null,
  credentialRevision: "revision-a",
  actorOpenId: null,
  expiresAt: null,
};

async function harness(
  disposition?: "retry" | "pending" | "failed",
  includeContext = false,
  withBindingResolver = true,
) {
  const home = await mkdtemp(path.join(os.tmpdir(), "task-manager-binding-"));
  const config = AlertTroubleshooterConfigSchema.parse({
    bot: { kind: "existing", botId: "bot-a" },
    chats: [{ chatId: "chat" }],
    attributionRecordRoot: "https://example.feishu.cn/wiki/original",
    troubleshootingSopDoc: "https://example.feishu.cn/wiki/sop",
    schedule: { enabled: false },
  });
  let state: PluginAppState = {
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
  let current: AlertTaskAuthBinding | Error = binding;
  const writes: string[] = [];
  let executions = 0;
  let workspaceCreations = 0;
  let lookupEffect = () => {};
  let executionEffect = async () => {};
  let bindingEffect = async () => {};
  let cancelEffect = async (_agentId: string) => {};
  let pauseEffect = async () => {};
  let bindingReads = 0;
  let snapshotBinding = false;
  let configReads = 0;
  let configReadEffect: (read: number) => void | Promise<void> = () => {};
  const cancelled: string[] = [];
  const pauseWrites: Array<{ config: AlertTroubleshooterConfig; recordId: string }> = [];
  const record = {
    recordId: "record",
    uniqueId: "unique",
    resultId: "result",
    tableDate: "20261206",
    messageId: null,
    chatId: null,
    chatName: null,
    messageText: "",
    messageTime: null,
    trigger: "manual" as const,
  };
  const unexpected = async (): Promise<never> => {
    throw new Error("unexpected app runtime operation");
  };
  const runtime: PluginAppRuntime = {
    get: async () => state,
    configure: async ({ defaultAgent, data }) => {
      state = { ...state, defaultAgent, data: { ...state.data, ...data } };
      return state;
    },
    listProjects: async () => {
      const snapshot = state;
      await configReadEffect(++configReads);
      return [snapshot];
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
  const logger = createTestLogger();
  const service = new PluginService({
    paseoHome: home,
    logger,
    mcpStore: new McpStore({ paseoHome: home, logger }),
    skillStore: new SkillStore({ paseoHome: home, logger }),
    bundledMarketplacePaths: [],
  });
  await service.attachAppRuntime(runtime);
  const configureConfig = (next: AlertTroubleshooterConfig | null) =>
    service.configureApp("plugin", "app", "project", state.defaultAgent, { config: next });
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
      resumeExistingTasks: true,
      resumeOriginalArtifacts: includeContext,
      maxAutomaticRetries: 3,
      ...(disposition
        ? { classifyFailure: () => ({ disposition, reason: "ordinary failure" }) }
        : {}),
      parseConfig: (value) => AlertTroubleshooterConfigSchema.parse(value),
      matchesAlert: () => true,
      scanMessages: async () => [],
      buildDefaultPrompt: () => "",
      executeRecord: async (input) => {
        executions++;
        await executionEffect();
        return {
          agentId: includeContext ? (input.item.agentId ?? "agent") : "agent",
          completion: { status: "succeeded", summary: "" },
        };
      },
    },
    pluginService: service,
    projectRegistry: {
      get: async () => ({
        projectId: "project",
        rootPath: home,
        kind: "non_git",
        displayName: "test",
        projectKey: null,
        customName: null,
        customIconRevision: null,
        parentProjectId: null,
        createdAt: "",
        updatedAt: "",
        archivedAt: null,
      }),
    },
    assistantStore: { get: () => null },
    teamStore: { get: () => null },
    recordStore: {
      upsertMessage: async () => record,
      listUnclaimed: async () => [],
      getRecord: async () => {
        writes.push("getRecord");
        lookupEffect();
        return record;
      },
      getRecordByUniqueId: async () => {
        writes.push("getByUniqueId");
        return record;
      },
      upsertManualResult: async () => {
        writes.push("upsertManualResult");
        return record;
      },
      markRunning: async () => {
        writes.push("claim");
      },
      markSucceeded: async () => {
        writes.push("succeeded");
      },
      markFailed: async () => {
        writes.push("failed");
      },
      markPending: async () => {
        writes.push("pending");
      },
      markRetryScheduled: async () => {
        writes.push("retry");
      },
      markPaused: async (input) => {
        writes.push("paused");
        pauseWrites.push(input);
        await pauseEffect();
      },
      ...(includeContext
        ? {
            resolveExecutionContext: async () => {
              writes.push("context");
              return {
                closeContext: {
                  baseToken: "current-base",
                  tableId: "current-table",
                  parentWikiToken: "current-root",
                  targetSpaceId: "current-space",
                },
              };
            },
          }
        : {}),
    },
    createAgent: async () => {
      throw new Error("unexpected launch");
    },
    createProjectWorkspace: async () => {
      workspaceCreations++;
      return { workspaceId: "workspace", cwd: home };
    },
    logger: createTestLogger(),
    cancelAgent: async (agentId) => {
      cancelled.push(agentId);
      await cancelEffect(agentId);
    },
    resolveTaskAuthBinding: withBindingResolver
      ? async () => {
          bindingReads++;
          const snapshot = current;
          await bindingEffect();
          const resolved = snapshotBinding ? snapshot : current;
          if (resolved instanceof Error) throw resolved;
          return resolved;
        }
      : undefined,
  };
  if (withBindingResolver) {
    options.resolveTaskAuthProof = async (input) => {
      const resolved = await options.resolveTaskAuthBinding!(input);
      return { binding: resolved, isCurrent: () => isDeepStrictEqual(resolved, current) };
    };
  }
  const manager = new ProjectAlertTroubleshooterManager(options);
  const queue = new AlertTroubleshooterQueueStore(home, "plugin");
  return {
    home,
    config,
    service,
    configureConfig,
    currentConfig: () => state.data.config,
    omitConfigurationGuard: () => {
      options.pluginService = {
        listAppProjects: service.listAppProjects.bind(service),
        configureApp: service.configureApp.bind(service),
      };
    },
    manager,
    queue,
    writes,
    pauseWrites,
    cancelled,
    bindingReads: () => bindingReads,
    changeConfig: (next: AlertTroubleshooterConfig | null) => {
      state = { ...state, data: { ...state.data, config: next } };
    },
    executions: () => executions,
    changeBinding: (next: AlertTaskAuthBinding | Error) => {
      current = next;
    },
    workspaceCreations: () => workspaceCreations,
    setLookupEffect: (effect: () => void) => {
      lookupEffect = effect;
    },
    setExecutionEffect: (effect: () => Promise<void>) => {
      executionEffect = effect;
    },
    setBindingEffect: (effect: () => Promise<void>) => {
      bindingEffect = effect;
    },
    snapshotBindingDuringResolution: () => {
      snapshotBinding = true;
    },
    setCancelEffect: (effect: (agentId: string) => Promise<void>) => {
      cancelEffect = effect;
    },
    setPauseEffect: (effect: () => Promise<void>) => {
      pauseEffect = effect;
    },
    setConfigReadEffect: (effect: (read: number) => void | Promise<void>) => {
      configReadEffect = effect;
    },
  };
}

describe("actual shared manager task binding", () => {
  it("R3 final-await serializes a configuration switch during the final real queue read before the sink", async () => {
    const f = await harness();
    try {
      const task = await f.queue.enqueue("project", {
        recordId: "record",
        trigger: "manual",
        originalAuth: { ...binding, source: "task_creation" },
        originalResources: {
          attributionRecordRoot: {
            kind: "wiki",
            url: f.config.attributionRecordRoot,
            nodeToken: "original",
          },
        },
      });
      const events: string[] = [];
      let switchPromise: Promise<PluginAppState> | undefined;
      const switchConfig = () => {
        events.push("switch-requested");
        switchPromise = f.configureConfig({
          ...f.config,
          bot: { kind: "existing", botId: "bot-b" },
          attributionRecordRoot: "https://example.feishu.cn/wiki/currentB",
        });
      };
      f.setConfigReadEffect((read) => {
        if (read !== 2) return;
        setImmediate(switchConfig);
      });
      f.setPauseEffect(async () => {
        events.push("sink");
        expect(f.currentConfig()).toEqual(f.config);
      });
      expect(await f.manager.pauseTasks("project", [task.id])).toEqual([task.id]);
      expect(events).toEqual(["switch-requested", "sink"]);
      expect(switchPromise).toBeDefined();
      await switchPromise;
      expect(f.currentConfig()).toMatchObject({ bot: { botId: "bot-b" } });
      expect(f.pauseWrites).toHaveLength(1);
      expect(f.pauseWrites[0]?.config.bot).toEqual(f.config.bot);
      expect(f.pauseWrites[0]?.config.attributionRecordRoot).toBe(f.config.attributionRecordRoot);
      const paused = await f.queue.peek("project", task.id);
      expect(paused?.status).toBe("paused");
      expect(paused?.attempts).toBe(task.attempts);
      expect(paused?.originalAuth).toEqual(task.originalAuth);
      expect(paused?.originalResources).toEqual(task.originalResources);
      expect(f.executions()).toBe(0);
    } finally {
      await f.manager.stop();
      await rm(f.home, { recursive: true, force: true });
    }
  });
  it.each(["requeued", "reclaimed", "repaused", "deleted", "unavailable"] as const)(
    "R3 final-await suppresses pause when ownership becomes %s during final config revalidation",
    async (race) => {
      const f = await harness();
      try {
        const task = await f.queue.enqueue("project", {
          recordId: "record",
          trigger: "manual",
          originalAuth: { ...binding, source: "task_creation" },
          originalResources: {
            attributionRecordRoot: {
              kind: "wiki",
              url: f.config.attributionRecordRoot,
              nodeToken: "original",
            },
          },
        });
        let changed = false;
        const later = new AlertTroubleshooterQueueStore(
          f.home,
          "plugin",
          () => new Date("2099-01-01T00:00:00Z"),
        );
        f.setConfigReadEffect(async (read) => {
          if (read !== 2) return;
          if (race === "unavailable") {
            await rm(
              path.join(f.home, "projects", "project", "plugin-data", "plugin", "alert-queue.json"),
            );
          } else if (race === "deleted") {
            await later.deleteMany("project", [task.id]);
          } else {
            await later.enqueue("project", {
              recordId: "record",
              trigger: "manual",
              force: true,
              resumeExisting: true,
            });
            if (race === "reclaimed") await later.claimNext("project");
            if (race === "repaused") await later.pause("project", [task.id]);
          }
          changed = true;
        });
        expect(await f.manager.pauseTasks("project", [task.id])).toEqual([task.id]);
        expect(changed).toBe(true);
        expect(f.pauseWrites).toEqual([]);
        const latest = await f.queue.peek("project", task.id);
        if (race === "deleted" || race === "unavailable") expect(latest).toBeNull();
        else {
          expect(latest?.status).toBe(
            { requeued: "queued", reclaimed: "running", repaused: "paused" }[race],
          );
          expect(latest?.originalAuth).toEqual(task.originalAuth);
          expect(latest?.originalResources).toEqual(task.originalResources);
        }
      } finally {
        await f.manager.stop();
        await rm(f.home, { recursive: true, force: true });
      }
    },
  );
  it("R3 final-await writes a stable owned pause only to the original Wiki", async () => {
    const f = await harness();
    try {
      const task = await f.queue.enqueue("project", {
        recordId: "record",
        trigger: "manual",
        originalAuth: { ...binding, source: "task_creation" },
        originalResources: {
          attributionRecordRoot: {
            kind: "wiki",
            url: f.config.attributionRecordRoot,
            nodeToken: "original",
          },
        },
      });
      await f.configureConfig({
        ...f.config,
        attributionRecordRoot: "https://example.feishu.cn/wiki/currentB",
      });
      expect(await f.manager.pauseTasks("project", [task.id])).toEqual([task.id]);
      expect(f.pauseWrites).toHaveLength(1);
      expect(f.pauseWrites[0]?.config.attributionRecordRoot).toBe(f.config.attributionRecordRoot);
      expect(f.pauseWrites[0]?.config.bot).toEqual(f.config.bot);
      expect(f.bindingReads()).toBe(1);
      expect((await f.queue.peek("project", task.id))?.status).toBe("paused");
    } finally {
      await f.manager.stop();
      await rm(f.home, { recursive: true, force: true });
    }
  });
  it("R3 final-await suppresses a configuration switch during identity resolution without deadlocking", async () => {
    const f = await harness();
    try {
      const task = await f.queue.enqueue("project", {
        recordId: "record",
        trigger: "manual",
        originalAuth: { ...binding, source: "task_creation" },
        originalResources: {
          attributionRecordRoot: {
            kind: "wiki",
            url: f.config.attributionRecordRoot,
            nodeToken: "original",
          },
        },
      });
      f.setBindingEffect(async () => {
        await f.configureConfig({ ...f.config, bot: { kind: "existing", botId: "bot-b" } });
      });
      expect(await f.manager.pauseTasks("project", [task.id])).toEqual([task.id]);
      expect(f.pauseWrites).toEqual([]);
      expect((await f.queue.peek("project", task.id))?.status).toBe("paused");
      expect(f.executions()).toBe(0);
      expect(f.workspaceCreations()).toBe(0);
    } finally {
      await f.manager.stop();
      await rm(f.home, { recursive: true, force: true });
    }
  });
  it("R3 final-await suppresses a same-config credential change during identity resolution", async () => {
    const f = await harness();
    try {
      const task = await f.queue.enqueue("project", {
        recordId: "record",
        trigger: "manual",
        originalAuth: { ...binding, source: "task_creation" },
        originalResources: {
          attributionRecordRoot: {
            kind: "wiki",
            url: f.config.attributionRecordRoot,
            nodeToken: "original",
          },
        },
      });
      let configured = false;
      f.service.attachAppCredentialRuntime({
        configure: async ({ data }) => {
          configured = true;
          f.changeBinding({ ...binding, appId: "app-b" });
          return data;
        },
      });
      f.setBindingEffect(async () => {
        await f.configureConfig(f.config);
      });
      f.snapshotBindingDuringResolution();
      expect(await f.manager.pauseTasks("project", [task.id])).toEqual([task.id]);
      expect(configured).toBe(true);
      expect(f.pauseWrites).toEqual([]);
      expect((await f.queue.peek("project", task.id))?.status).toBe("paused");
    } finally {
      await f.manager.stop();
      await rm(f.home, { recursive: true, force: true });
    }
  });
  it("R3 final-await allows a started sink to reenter configuration serialization", async () => {
    const f = await harness();
    try {
      const task = await f.queue.enqueue("project", {
        recordId: "record",
        trigger: "manual",
        originalAuth: { ...binding, source: "task_creation" },
        originalResources: {
          attributionRecordRoot: {
            kind: "wiki",
            url: f.config.attributionRecordRoot,
            nodeToken: "original",
          },
        },
      });
      f.setPauseEffect(async () => {
        await f.configureConfig({ ...f.config, bot: { kind: "existing", botId: "bot-b" } });
        expect((await f.queue.peek("project", task.id))?.status).toBe("paused");
      });
      expect(await f.manager.pauseTasks("project", [task.id])).toEqual([task.id]);
      expect(f.pauseWrites).toHaveLength(1);
      expect(f.pauseWrites[0]?.config.bot).toEqual(f.config.bot);
      expect(f.currentConfig()).toMatchObject({ bot: { botId: "bot-b" } });
    } finally {
      await f.manager.stop();
      await rm(f.home, { recursive: true, force: true });
    }
  });
  it("R3 final-await settles original Agent cancellation before validating guarded configuration", async () => {
    const f = await harness();
    try {
      const task = await f.queue.enqueue("project", {
        recordId: "record",
        trigger: "manual",
        originalAuth: { ...binding, source: "task_creation" },
        originalResources: {
          attributionRecordRoot: {
            kind: "wiki",
            url: f.config.attributionRecordRoot,
            nodeToken: "original",
          },
        },
      });
      await f.queue.claimNext("project");
      await f.queue.attachAgent("project", task.id, "original-G");
      f.setCancelEffect(async () => {
        await f.configureConfig({ ...f.config, bot: { kind: "existing", botId: "bot-b" } });
        f.changeBinding({ ...binding, appId: "app-b", botId: "bot-b" });
      });
      expect(await f.manager.pauseTasks("project", [task.id])).toEqual([task.id]);
      expect(f.cancelled).toEqual(["original-G"]);
      expect(f.pauseWrites).toEqual([]);
      const paused = await f.queue.peek("project", task.id);
      expect(paused?.status).toBe("paused");
      expect(paused?.attempts).toBe(1);
      expect(paused?.agentId).toBe("original-G");
      expect(paused?.originalAuth).toEqual(task.originalAuth);
      expect(paused?.originalResources).toEqual(task.originalResources);
      expect(f.executions()).toBe(0);
      expect(f.workspaceCreations()).toBe(0);
    } finally {
      await f.manager.stop();
      await rm(f.home, { recursive: true, force: true });
    }
  });
  it("R3 final-await safely suppresses the optional write when the owning configuration API is absent", async () => {
    const f = await harness();
    try {
      const task = await f.queue.enqueue("project", {
        recordId: "record",
        trigger: "manual",
        originalAuth: { ...binding, source: "task_creation" },
        originalResources: {
          attributionRecordRoot: {
            kind: "wiki",
            url: f.config.attributionRecordRoot,
            nodeToken: "original",
          },
        },
      });
      f.omitConfigurationGuard();
      expect(await f.manager.pauseTasks("project", [task.id])).toEqual([task.id]);
      expect(f.pauseWrites).toEqual([]);
      expect((await f.queue.peek("project", task.id))?.status).toBe("paused");
    } finally {
      await f.manager.stop();
      await rm(f.home, { recursive: true, force: true });
    }
  });
  it.each(["mismatch", "unavailable", "identity", "resource", "current", "config"] as const)(
    "R3 pauses locally without record ports when binding is %s",
    async (failure) => {
      const f = await harness();
      try {
        const task = await f.queue.enqueue("project", {
          recordId: "record",
          trigger: "manual",
          originalAuth:
            failure === "identity" ? undefined : { ...binding, source: "task_creation" },
          originalResources:
            failure === "resource"
              ? undefined
              : {
                  attributionRecordRoot: {
                    kind: "wiki",
                    url: f.config.attributionRecordRoot,
                    nodeToken: "original",
                  },
                },
        });
        if (failure === "mismatch") f.changeBinding({ ...binding, appId: "app-b", botId: "bot-b" });
        if (failure === "unavailable") f.changeBinding(new Error("unavailable"));
        if (failure === "current") f.changeBinding({ ...binding, appId: null });
        if (failure === "config") f.changeConfig(null);
        expect(await f.manager.pauseTasks("project", [task.id])).toEqual([task.id]);
        expect(f.writes).toEqual([]);
        const paused = await f.queue.peek("project", task.id);
        expect(paused?.status).toBe("paused");
        expect(paused?.attempts).toBe(task.attempts);
        expect(paused?.originalAuth).toEqual(task.originalAuth);
        expect(paused?.originalResources).toEqual(task.originalResources);
        expect(f.executions()).toBe(0);
      } finally {
        await f.manager.stop();
        await rm(f.home, { recursive: true, force: true });
      }
    },
  );
  it.each(["queued", "running"] as const)(
    "R3 writes pause for owned %s tasks with same identity using only original Wiki",
    async (status) => {
      const f = await harness();
      try {
        const task = await f.queue.enqueue("project", {
          recordId: "record",
          trigger: "manual",
          originalAuth: { ...binding, source: "task_creation" },
          originalResources: {
            attributionRecordRoot: {
              kind: "wiki",
              url: f.config.attributionRecordRoot,
              nodeToken: "original",
            },
          },
        });
        if (status === "running") {
          await f.queue.claimNext("project");
          await f.queue.attachAgent("project", task.id, "original-G");
        }
        f.changeConfig({
          ...f.config,
          attributionRecordRoot: "https://example.feishu.cn/wiki/currentB",
        });
        f.changeBinding({ ...binding, credentialRevision: "revision-b" });
        f.setPauseEffect(async () => {
          const latest = await f.queue.peek("project", task.id);
          expect(latest?.status).toBe("paused");
          expect(latest?.attempts).toBe(status === "running" ? 1 : 0);
        });
        expect(await f.manager.pauseTasks("project", [task.id])).toEqual([task.id]);
        expect(f.writes).toEqual(["paused"]);
        expect(f.pauseWrites[0]?.config.attributionRecordRoot).toBe(f.config.attributionRecordRoot);
        expect(f.bindingReads()).toBeGreaterThan(0);
        expect(f.pauseWrites[0]?.config.bot).toEqual(f.config.bot);
        expect(f.cancelled).toEqual(status === "running" ? ["original-G"] : []);
        const paused = await f.queue.peek("project", task.id);
        expect(paused?.originalAuth).toEqual(task.originalAuth);
        expect(paused?.originalResources).toEqual(task.originalResources);
        expect(f.executions()).toBe(0);
      } finally {
        await f.manager.stop();
        await rm(f.home, { recursive: true, force: true });
      }
    },
  );
  it("R3 reads latest binding after cancellation changes Project configuration", async () => {
    const f = await harness();
    try {
      const task = await f.queue.enqueue("project", {
        recordId: "record",
        trigger: "manual",
        originalAuth: { ...binding, source: "task_creation" },
        originalResources: {
          attributionRecordRoot: {
            kind: "wiki",
            url: f.config.attributionRecordRoot,
            nodeToken: "original",
          },
        },
      });
      await f.queue.claimNext("project");
      await f.queue.attachAgent("project", task.id, "original-G");
      f.setCancelEffect(async () => {
        f.changeConfig({
          ...f.config,
          bot: { kind: "existing", botId: "bot-b" },
          attributionRecordRoot: "https://example.feishu.cn/wiki/currentB",
        });
        f.changeBinding({ ...binding, appId: "app-b", botId: "bot-b" });
      });
      expect(await f.manager.pauseTasks("project", [task.id])).toEqual([task.id]);
      expect(f.cancelled).toEqual(["original-G"]);
      expect(f.writes).toEqual([]);
      expect((await f.queue.peek("project", task.id))?.status).toBe("paused");
    } finally {
      await f.manager.stop();
      await rm(f.home, { recursive: true, force: true });
    }
  });
  it("R3 rechecks latest configuration separately before each pause record port", async () => {
    const f = await harness();
    try {
      const tasks = await Promise.all(
        ["first", "second"].map((recordId) =>
          f.queue.enqueue("project", {
            recordId,
            trigger: "manual",
            originalAuth: { ...binding, source: "task_creation" },
            originalResources: {
              attributionRecordRoot: {
                kind: "wiki",
                url: f.config.attributionRecordRoot,
                nodeToken: "original",
              },
            },
          }),
        ),
      );
      f.setPauseEffect(async () => {
        f.changeConfig({
          ...f.config,
          bot: { kind: "existing", botId: "bot-b" },
          attributionRecordRoot: "https://example.feishu.cn/wiki/currentB",
        });
        f.changeBinding({ ...binding, appId: "app-b", botId: "bot-b" });
      });
      expect(
        await f.manager.pauseTasks(
          "project",
          tasks.map((task) => task.id),
        ),
      ).toEqual(tasks.map((task) => task.id));
      expect(f.pauseWrites.map((write) => write.recordId)).toEqual(["first"]);
      expect(f.pauseWrites[0]?.config.attributionRecordRoot).toBe(f.config.attributionRecordRoot);
      expect(f.bindingReads()).toBe(2);
      for (const task of tasks)
        expect((await f.queue.peek("project", task.id))?.status).toBe("paused");
    } finally {
      await f.manager.stop();
      await rm(f.home, { recursive: true, force: true });
    }
  });
  it.each(["requeued", "reclaimed", "repaused", "deleted", "unavailable"] as const)(
    "R3 suppresses pause port when paused ownership becomes %s during identity resolution",
    async (race) => {
      const f = await harness();
      try {
        const task = await f.queue.enqueue("project", {
          recordId: "record",
          trigger: "manual",
          originalAuth: { ...binding, source: "task_creation" },
          originalResources: {
            attributionRecordRoot: {
              kind: "wiki",
              url: f.config.attributionRecordRoot,
              nodeToken: "original",
            },
          },
        });
        let resolved = false;
        const laterQueue = new AlertTroubleshooterQueueStore(
          f.home,
          "plugin",
          () => new Date("2099-01-01T00:00:00Z"),
        );
        f.setBindingEffect(async () => {
          resolved = true;
          if (race === "unavailable") {
            await rm(
              path.join(f.home, "projects", "project", "plugin-data", "plugin", "alert-queue.json"),
            );
            return;
          }
          if (race === "deleted") {
            await f.queue.deleteMany("project", [task.id]);
            return;
          }
          await laterQueue.enqueue("project", {
            recordId: "record",
            trigger: "manual",
            force: true,
            resumeExisting: true,
          });
          if (race === "reclaimed") await laterQueue.claimNext("project");
          if (race === "repaused") await laterQueue.pause("project", [task.id]);
        });
        expect(await f.manager.pauseTasks("project", [task.id])).toEqual([task.id]);
        expect(f.writes).toEqual([]);
        expect(resolved).toBe(true);
        const latest = await f.queue.peek("project", task.id);
        if (race === "deleted" || race === "unavailable") expect(latest).toBeNull();
        else {
          const expected = { reclaimed: "running", requeued: "queued", repaused: "paused" };
          expect(latest?.status).toBe(expected[race]);
          expect(latest?.originalAuth).toEqual(task.originalAuth);
          expect(latest?.originalResources).toEqual(task.originalResources);
        }
      } finally {
        await f.manager.stop();
        await rm(f.home, { recursive: true, force: true });
      }
    },
  );
  it("R3 suppresses pause when configuration changes while the old binding is resolving", async () => {
    const f = await harness();
    try {
      const task = await f.queue.enqueue("project", {
        recordId: "record",
        trigger: "manual",
        originalAuth: { ...binding, source: "task_creation" },
        originalResources: {
          attributionRecordRoot: {
            kind: "wiki",
            url: f.config.attributionRecordRoot,
            nodeToken: "original",
          },
        },
      });
      f.setBindingEffect(async () => {
        f.changeConfig({
          ...f.config,
          bot: { kind: "existing", botId: "bot-b" },
          attributionRecordRoot: "https://example.feishu.cn/wiki/currentB",
        });
      });
      expect(await f.manager.pauseTasks("project", [task.id])).toEqual([task.id]);
      expect(f.writes).toEqual([]);
      expect(f.bindingReads()).toBe(1);
      expect((await f.queue.peek("project", task.id))?.status).toBe("paused");
    } finally {
      await f.manager.stop();
      await rm(f.home, { recursive: true, force: true });
    }
  });
  it("R3 keeps pause local when the identity resolver is unavailable", async () => {
    const f = await harness(undefined, false, false);
    try {
      const task = await f.queue.enqueue("project", {
        recordId: "record",
        trigger: "manual",
        originalAuth: { ...binding, source: "task_creation" },
        originalResources: {
          attributionRecordRoot: {
            kind: "wiki",
            url: f.config.attributionRecordRoot,
            nodeToken: "original",
          },
        },
      });
      expect(await f.manager.pauseTasks("project", [task.id])).toEqual([task.id]);
      expect(f.writes).toEqual([]);
      expect((await f.queue.peek("project", task.id))?.status).toBe("paused");
    } finally {
      await f.manager.stop();
      await rm(f.home, { recursive: true, force: true });
    }
  });
  it("consumes original workflow refs without re-claim or current context resolution on an accepted Argos resume", async () => {
    const f = await harness(undefined, true);
    try {
      const refs = {
        baseToken: "original-base",
        tableId: "original-table",
        parentWikiToken: "original",
        targetSpaceId: "original-space",
      };
      const task = await f.queue.enqueue("project", {
        recordId: "record",
        uniqueId: "unique",
        resultId: "result",
        trigger: "manual",
        originalAuth: { ...binding, source: "task_creation" },
        originalResources: {
          attributionRecordRoot: {
            kind: "wiki",
            url: f.config.attributionRecordRoot,
            nodeToken: "original",
          },
          workspaceId: "original-workspace",
          workspaceCwd: f.home,
          resultDirectory: path.join(f.home, "d1"),
          workItemsFile: path.join(f.home, "w1"),
          originalArtifactAttempt: 1,
          recordWorkflowRefs: refs,
          stageAgents: [{ stage: "investigation", round: 1, agentId: "original-G" }],
        },
      });
      await f.queue.claimNext("project");
      await f.queue.complete("project", task.id, "original-G", "pending");
      await f.manager.enqueueRecord("project", "unique");
      await f.manager.stop();
      expect(f.writes).toEqual(["getRecord", "succeeded"]);
      expect(f.workspaceCreations()).toBe(0);
      expect(
        (await f.queue.peek("project", task.id))?.originalResources?.recordWorkflowRefs,
      ).toEqual(refs);
      expect((await f.queue.peek("project", task.id))?.agentId).toBe("original-G");
    } finally {
      await f.manager.stop();
      await rm(f.home, { recursive: true, force: true });
    }
  });
  it.each([
    ["retry", "mismatch"],
    ["pending", "mismatch"],
    ["failed", "mismatch"],
    ["retry", "unavailable"],
    ["pending", "unavailable"],
    ["failed", "unavailable"],
    ["retry", "unknown"],
    ["pending", "unknown"],
    ["failed", "unknown"],
  ] as const)(
    "settles %s locally when identity becomes %s during an ordinary failure",
    async (disposition, change) => {
      const f = await harness(disposition);
      try {
        const resources = {
          attributionRecordRoot: {
            kind: "wiki" as const,
            url: f.config.attributionRecordRoot,
            nodeToken: "original",
          },
          resultDirectory: path.join(f.home, "original-evidence"),
          workItemsFile: path.join(f.home, "original-work-items.json"),
        };
        const task = await f.queue.enqueue("project", {
          recordId: "record",
          uniqueId: "unique",
          trigger: "manual",
          originalAuth: { ...binding, source: "task_creation" },
          originalResources: resources,
        });
        f.setExecutionEffect(async () => {
          await f.queue.attachAgent("project", task.id, "original-agent");
          f.changeBinding(
            change === "unavailable"
              ? new Error("missing")
              : { ...binding, appId: change === "mismatch" ? "app-b" : null },
          );
          throw new Error("ordinary execution error");
        });
        await f.manager.start();
        await f.manager.stop();
        expect(f.writes).toEqual(["getRecord", "claim"]);
        const settled = await f.queue.peek("project", task.id);
        expect(settled?.status).toBe("pending");
        expect(settled?.agentId).toBe("original-agent");
        expect(settled?.attempts).toBe(1);
        expect(settled?.originalAuth).toEqual(task.originalAuth);
        expect(settled?.originalResources).toMatchObject(resources);
      } finally {
        await f.manager.stop();
        await rm(f.home, { recursive: true, force: true });
      }
    },
  );
  it("blocks a proven historical identity with unknown original resource before all record ports", async () => {
    const f = await harness();
    try {
      const task = await f.queue.enqueue("project", {
        recordId: "record",
        uniqueId: "unique",
        trigger: "manual",
        originalAuth: { ...binding, source: "original_agent_launch" },
      });
      await f.manager.start();
      await f.manager.stop();
      expect(f.writes).toEqual([]);
      expect(f.executions()).toBe(0);
      expect((await f.queue.peek("project", task.id))?.status).toBe("pending");
      expect((await f.queue.peek("project", task.id))?.originalResources).toBeUndefined();
    } finally {
      await f.manager.stop();
      await rm(f.home, { recursive: true, force: true });
    }
  });
  it("captures auth and original resource on actual creation and accepted workspace before execution", async () => {
    const f = await harness();
    try {
      await f.manager.enqueueRecord("project", "unique");
      await f.manager.stop();
      const task = (await f.manager.listTasks("project"))[0]!;
      expect(task.originalAuth).toEqual({ ...binding, source: "task_creation" });
      expect(task.originalResources?.attributionRecordRoot?.nodeToken).toBe("original");
      expect(task.originalResources?.workspaceCwd).toBe(f.home);
      expect(f.executions()).toBe(1);
    } finally {
      await f.manager.stop();
      await rm(f.home, { recursive: true, force: true });
    }
  });

  it("blocks changed identity before reads that ensure fields, claims, or pending business writes", async () => {
    const f = await harness();
    try {
      const task = await f.queue.enqueue("project", {
        recordId: "record",
        uniqueId: "unique",
        trigger: "manual",
        originalAuth: { ...binding, source: "task_creation" },
      });
      f.changeBinding({ ...binding, appId: "app-b", botId: "bot-b" });
      await f.manager.start();
      await f.manager.stop();
      expect(f.writes).toEqual([]);
      expect(f.executions()).toBe(0);
      expect((await f.queue.peek("project", task.id))?.status).toBe("pending");
      expect((await f.queue.peek("project", task.id))?.originalAuth?.appId).toBe("app-a");
    } finally {
      await f.manager.stop();
      await rm(f.home, { recursive: true, force: true });
    }
  });

  it.each(["unique", "result"])(
    "checks an existing %s task before manual lookup or upsert",
    async (reference) => {
      const f = await harness();
      try {
        const task = await f.queue.enqueue("project", {
          recordId: "record",
          uniqueId: "unique",
          resultId: "result",
          trigger: "manual",
          originalAuth: { ...binding, source: "task_creation" },
        });
        f.changeBinding({ ...binding, appId: "app-b" });
        await expect(
          reference === "unique"
            ? f.manager.enqueueRecord("project", "unique")
            : f.manager.enqueueResultId("project", "result"),
        ).rejects.toThrow("身份不一致");
        expect(f.writes).toEqual([]);
        expect((await f.queue.peek("project", task.id))?.attempts).toBe(0);
      } finally {
        await f.manager.stop();
        await rm(f.home, { recursive: true, force: true });
      }
    },
  );

  it("rechecks identity after record lookup before claiming business work", async () => {
    const f = await harness();
    try {
      await f.queue.enqueue("project", {
        recordId: "record",
        uniqueId: "unique",
        trigger: "manual",
        originalAuth: { ...binding, source: "task_creation" },
        originalResources: {
          attributionRecordRoot: {
            kind: "wiki",
            url: f.config.attributionRecordRoot,
            nodeToken: "original",
          },
        },
      });
      f.setLookupEffect(() => f.changeBinding({ ...binding, appId: "app-b" }));
      await f.manager.start();
      await f.manager.stop();
      expect(f.writes).toEqual(["getRecord"]);
      expect(f.executions()).toBe(0);
    } finally {
      await f.manager.stop();
      await rm(f.home, { recursive: true, force: true });
    }
  });

  it("refreshes only effective revision while preserving original identity, task and Agent on resume", async () => {
    const f = await harness();
    try {
      const task = await f.queue.enqueue("project", {
        recordId: "record",
        uniqueId: "unique",
        resultId: "result",
        trigger: "manual",
        originalAuth: { ...binding, source: "task_creation" },
        originalResources: {
          attributionRecordRoot: {
            kind: "wiki",
            url: "https://example.feishu.cn/wiki/original",
            nodeToken: "original",
          },
          workspaceId: "original-workspace",
          workspaceCwd: f.home,
        },
      });
      await f.queue.complete("project", task.id, "original-agent", "pending");
      f.changeBinding({ ...binding, credentialRevision: "revision-b" });
      await f.manager.enqueueRecord("project", "unique");
      await f.manager.stop();
      const resumed = await f.queue.peek("project", task.id);
      expect(await f.manager.listTasks("project")).toHaveLength(1);
      expect(resumed?.originalAuth).toEqual(task.originalAuth);
      expect(resumed?.effectiveCredentialRevision).toBe("revision-b");
      expect(resumed?.originalResources?.attributionRecordRoot?.nodeToken).toBe("original");
      expect(f.writes).not.toContain("getByUniqueId");
      expect(f.workspaceCreations()).toBe(0);
      expect(resumed?.originalResources?.workspaceId).toBe("original-workspace");
    } finally {
      await f.manager.stop();
      await rm(f.home, { recursive: true, force: true });
    }
  });
});
