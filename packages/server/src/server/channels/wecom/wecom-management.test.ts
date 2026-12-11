import { mkdtemp, rm, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, expect, it, vi } from "vitest";
import { WecomChannelStore } from "./wecom-channel-store.js";
import { WecomChannelService } from "./wecom-channel-service.js";
import { WecomChannelManagement } from "./wecom-management.js";
import { WecomChannelSession } from "./wecom-channel-session.js";
import type { WecomExecutionPort } from "./wecom-execution-port.js";
import type { WecomChannelServiceOptions } from "./wecom-channel-service.js";
import type { WecomAutomationTask } from "@getpaseo/protocol/messages";

const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});
async function fixture(serviceOptions?: Partial<WecomChannelServiceOptions>) {
  const home = await mkdtemp(path.join(os.tmpdir(), "wecom-management-"));
  homes.push(home);
  const logger = pino({ level: "silent" });
  const execution = {
    validate: vi.fn<WecomExecutionPort["validate"]>(async (input) => input),
    create: vi.fn<WecomExecutionPort["create"]>(async () => "agent"),
    exists: vi.fn<WecomExecutionPort["exists"]>(async () => true),
    run: vi.fn<WecomExecutionPort["run"]>(async () => "answer"),
    respond: vi.fn<WecomExecutionPort["respond"]>(async () => {}),
  };
  const store = new WecomChannelStore({ paseoHome: home, logger });
  store.configure({ botId: "legacy", secret: "legacy-secret", enabled: false });
  const legacy = new WecomChannelService({ store, paseoHome: home, logger, execution });
  const management = new WecomChannelManagement({
    paseoHome: home,
    logger,
    execution,
    legacyStore: store,
    legacyService: legacy,
    serviceOptions,
  });
  return { home, store, legacy, management, execution };
}
it("quality legacy RPC rejects an existing platform bot identity just like management", async () => {
  const f = await fixture();
  const emit = vi.fn();
  const session = new WecomChannelSession({
    host: { emit },
    store: f.store,
    logger: pino({ level: "silent" }),
    service: f.legacy,
    management: f.management,
    actor: "actor",
    canManage: () => true,
  });
  try {
    await f.management.manage(
      { action: "saveBot", config: { botId: "second", secret: "second-secret", enabled: false } },
      "actor",
      () => true,
    );
    const before = await readFile(f.store.getFilePath(), "utf8");
    for (const botId of ["second", " second "]) {
      await session.handleRequest({
        type: "channel.wecom.set_config.request",
        requestId: "duplicate",
        botId,
        secret: "replacement-secret",
        enabled: false,
      });
      expect(emit.mock.lastCall![0]).toMatchObject({
        type: "channel.wecom.set_config.response",
        payload: { requestId: "duplicate", config: null, error: expect.any(String) },
      });
      await expect(
        f.management.manage(
          {
            action: "saveBot",
            botKey: "legacy",
            config: { botId: botId.trim(), secret: "replacement-secret" },
          },
          "actor",
          () => true,
        ),
      ).rejects.toThrow("wecom_bot_duplicate");
    }
    expect(await readFile(f.store.getFilePath(), "utf8")).toBe(before);
    expect(f.store.getSecret()).toBe("legacy-secret");
    expect(
      (await f.management.manage({ action: "list" }, "actor", () => true)).bots.map(
        (bot) => bot.config.botId,
      ),
    ).toEqual(["legacy", "second"]);
  } finally {
    await f.management.stop();
  }
});

it("quality legacy RPC serializes identity changes with a pending management save", async () => {
  const f = await fixture();
  let started!: () => void;
  let release!: () => void;
  const validating = new Promise<void>((resolve) => {
    started = resolve;
  });
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  f.execution.validate.mockImplementation(async (input) => {
    started();
    await blocked;
    return input;
  });
  const emit = vi.fn();
  const session = new WecomChannelSession({
    host: { emit },
    store: f.store,
    logger: pino({ level: "silent" }),
    service: f.legacy,
    management: f.management,
    actor: "actor",
    canManage: () => true,
  });
  try {
    const saving = f.management.manage(
      { action: "saveBot", config: { botId: "second", secret: "second-secret", enabled: true } },
      "actor",
      () => true,
    );
    await validating;
    const changing = session.handleRequest({
      type: "channel.wecom.set_config.request",
      requestId: "race",
      botId: "second",
      secret: "replacement-secret",
      enabled: false,
    });
    release();
    await Promise.all([saving, changing]);
    expect(emit.mock.lastCall![0].payload).toMatchObject({
      config: null,
      error: expect.any(String),
    });
    expect(f.store.getConfig()?.botId).toBe("legacy");
    expect(
      (await f.management.manage({ action: "list" }, "actor", () => true)).bots.map(
        (bot) => bot.config.botId,
      ),
    ).toEqual(["legacy", "second"]);
  } finally {
    release();
    await f.management.stop();
  }
});

it.each([true, false])(
  "quality legacy RPC keeps empty-host and unknown-bot compatibility with management=%s",
  async (managed) => {
    const f = await fixture();
    f.store.clear();
    const emit = vi.fn();
    const session = new WecomChannelSession({
      host: { emit },
      store: f.store,
      logger: pino({ level: "silent" }),
      service: f.legacy,
      management: managed ? f.management : undefined,
      actor: "",
      canManage: () => true,
    });
    try {
      await session.handleRequest({
        type: "channel.wecom.set_config.request",
        requestId: "empty",
        enabled: false,
      });
      expect(emit.mock.lastCall![0].payload).toMatchObject({
        config: { botId: "", enabled: false, hasSecret: false },
        error: null,
      });
      await session.handleRequest({
        type: "channel.wecom.set_config.request",
        requestId: "unknown",
        botId: "unknown",
        secret: "private-secret",
        enabled: false,
      });
      expect(emit.mock.lastCall![0].payload).toMatchObject({
        config: { botId: "unknown", enabled: false, hasSecret: true },
        error: null,
      });
      await session.handleRequest({
        type: "channel.wecom.set_config.request",
        requestId: "same",
        enabled: false,
      });
      expect(emit.mock.lastCall![0].payload.error).toBeNull();
      expect(f.store.getSecret()).toBe("private-secret");
      expect(JSON.stringify(emit.mock.calls)).not.toContain("private-secret");
    } finally {
      await f.management.stop();
    }
  },
);

it("keeps legacy first and persists independent bot identities and credentials", async () => {
  const f = await fixture();
  const result = await f.management.manage(
    { action: "saveBot", config: { botId: "second", secret: "second-secret", enabled: false } },
    "actor",
    () => true,
  );
  expect(result.bots.map((bot) => bot.config?.botId)).toEqual(["legacy", "second"]);
  const botKey = result.bots[1]!.botKey;
  expect(JSON.stringify(result)).not.toContain("second-secret");
  await f.management.stop();
  const restored = new WecomChannelManagement({
    paseoHome: f.home,
    logger: pino({ level: "silent" }),
    execution: f.execution,
    legacyStore: f.store,
    legacyService: new WecomChannelService({
      store: f.store,
      paseoHome: f.home,
      logger: pino({ level: "silent" }),
      execution: f.execution,
    }),
  });
  const snapshot = await restored.manage({ action: "list" }, "actor", () => true);
  expect(snapshot.bots[1]!.botKey).toBe(botKey);
  expect(f.store.getSecret()).toBe("legacy-secret");
  await restored.stop();
});
it("does not expose an empty legacy bot on a fresh or restored host", async () => {
  const f = await fixture();
  f.store.clear();
  expect((await f.management.manage({ action: "list" }, "actor", () => true)).bots).toEqual([]);
  const added = await f.management.manage(
    { action: "saveBot", config: { botId: "real", secret: "private", enabled: false } },
    "actor",
    () => true,
  );
  expect(added.bots.map((bot) => bot.config.botId)).toEqual(["real"]);
  await f.management.stop();
  const logger = pino({ level: "silent" });
  const restored = new WecomChannelManagement({
    paseoHome: f.home,
    logger,
    execution: f.execution,
    legacyStore: f.store,
    legacyService: new WecomChannelService({
      store: f.store,
      paseoHome: f.home,
      logger,
      execution: f.execution,
    }),
  });
  try {
    expect(
      (await restored.manage({ action: "list" }, "actor", () => true)).bots.map(
        (bot) => bot.config.botId,
      ),
    ).toEqual(["real"]);
    f.store.configure({ botId: "configured-legacy", secret: "secret", enabled: false });
    expect(
      (await restored.manage({ action: "list" }, "actor", () => true)).bots.map(
        (bot) => bot.config.botId,
      ),
    ).toEqual(["configured-legacy", "real"]);
  } finally {
    await restored.stop();
  }
});
it.each([
  { projectId: "new", cwd: undefined, expected: undefined },
  { projectId: "new", cwd: "/explicit", expected: "/explicit" },
  { projectId: "old", cwd: undefined, expected: "/old-project" },
])(
  "normalizes Project updates before validation and persistence: %j",
  async ({ projectId, cwd, expected }) => {
    const f = await fixture();
    f.store.configure({ projectId: "old", cwd: "/old-project", provider: "codex" });
    f.execution.validate.mockImplementation(async (input) => {
      expect(input.cwd).toBe(expected);
      return input;
    });
    try {
      const result = await f.management.manage(
        {
          action: "saveBot",
          botKey: "legacy",
          config: { projectId, enabled: true, ...(cwd === undefined ? {} : { cwd }) },
        },
        "actor",
        () => true,
      );
      expect(f.execution.validate).toHaveBeenCalled();
      expect(result.bots[0]!.config.cwd).toBe(expected);
      expect(f.store.getConfig()?.cwd).toBe(expected);
      expect(JSON.parse(await readFile(f.store.getFilePath(), "utf8")).config.cwd).toBe(expected);
    } finally {
      await f.management.stop();
    }
  },
);

it("persists application ownership across restart and retries/cancels the same receipt", async () => {
  const serviceOptions: Partial<WecomChannelServiceOptions> = {
    authorize: async () => ({
      authUrl: "https://work.weixin.qq.com/ai/qc/auth",
      expiresAt: Date.now() + 300000,
      waitForCredentials: () => new Promise(() => {}),
      cancel() {},
    }),
  };
  const f = await fixture(serviceOptions);
  const applied = await f.management.manage(
    {
      action: "apply",
      options: { provider: "codex", cwd: f.home, modeId: "ask", thinkingOptionId: "high" },
    },
    "actor",
    () => true,
  );
  expect(applied.application).not.toBeNull();
  const applicationId = applied.application!.id;
  const botKey = applied.bots[1]!.botKey;
  await f.management.stop();
  const logger = pino({ level: "silent" });
  const restored = new WecomChannelManagement({
    paseoHome: f.home,
    logger,
    execution: f.execution,
    legacyStore: f.store,
    legacyService: new WecomChannelService({
      store: f.store,
      paseoHome: f.home,
      logger,
      execution: f.execution,
    }),
    serviceOptions,
  });
  try {
    await expect(
      restored.manage(
        { action: "application", applicationId, command: "get" },
        "other",
        () => true,
      ),
    ).rejects.toThrow("application_not_found");
    const snapshot = await restored.manage(
      { action: "application", applicationId, command: "get" },
      "actor",
      () => true,
    );
    expect(snapshot.application!.id).toBe(applicationId);
    expect(snapshot.bots[1]!.botKey).toBe(botKey);
    expect(snapshot.application!.status).toBe("failed");
    const retry = await restored.manage(
      { action: "application", applicationId, command: "retry" },
      "actor",
      () => true,
    );
    expect(retry.application!.id).toBe(applicationId);
    const cancelled = await restored.manage(
      { action: "application", applicationId, command: "cancel" },
      "actor",
      () => true,
    );
    expect(cancelled.application!.status).toBe("cancelled");
  } finally {
    await restored.stop();
  }
});

it("rechecks management after validation and cleans up rejected/duplicate additions", async () => {
  const f = await fixture();
  let authorized = true;
  f.execution.validate.mockImplementation(async (input) => {
    authorized = false;
    return input;
  });
  await expect(
    f.management.manage(
      { action: "saveBot", config: { botId: "second", secret: "secret", enabled: true } },
      "actor",
      () => authorized,
    ),
  ).rejects.toThrow("management_required");
  await expect(
    f.management.manage(
      { action: "saveBot", config: { botId: "legacy", secret: "secret", enabled: false } },
      "actor",
      () => true,
    ),
  ).rejects.toThrow("bot_duplicate");
  expect((await f.management.manage({ action: "list" }, "actor", () => true)).bots).toHaveLength(1);
  await f.management.stop();
});
it("requires live management authority and rejects unsupported callback metadata rules", async () => {
  const f = await fixture();
  await expect(f.management.manage({ action: "list" }, "actor", () => false)).rejects.toThrow(
    "management_required",
  );
  await expect(
    f.management.manage(
      {
        action: "saveTask",
        task: {
          id: "task",
          botKey: "legacy",
          kind: "group",
          name: "task",
          enabled: false,
          prompt: "process",
          whitelist: {
            id: "leaf",
            type: "leaf",
            scope: "conversation",
            rule: { id: "rule", type: "group_name_regex", pattern: "P0" },
          },
        },
      },
      "actor",
      () => true,
    ),
  ).rejects.toThrow("unsupported");
  await f.management.stop();
});
it.each([true, false])(
  "enforces the bot permission ceiling when saving enabled=%s tasks",
  async (enabled) => {
    const f = await fixture();
    f.store.configure({ provider: "codex", modeId: "read-only" });
    const task: WecomAutomationTask = {
      id: "ceiling",
      botKey: "legacy",
      kind: "proxy",
      name: "task",
      enabled,
      prompt: "process",
    };
    try {
      for (const override of [
        { modeId: "full-access" },
        { modeId: "unknown" },
        { provider: "claude", modeId: "read-only" },
        { provider: "claude", modeId: "" },
      ]) {
        await expect(
          f.management.manage(
            { action: "saveTask", task: { ...task, ...override } },
            "actor",
            () => true,
          ),
        ).rejects.toThrow(/Task permissions must inherit.*edit the bot/);
      }
      expect(
        (await f.management.manage({ action: "listTasks" }, "actor", () => true)).tasks,
      ).toEqual([]);
      for (const override of [
        {},
        { provider: "", modeId: "" },
        { provider: "codex", modeId: "read-only" },
      ]) {
        const result = await f.management.manage(
          { action: "saveTask", task: { ...task, ...override } },
          "actor",
          () => true,
        );
        expect(result.tasks).toHaveLength(1);
      }
      if (enabled)
        expect(f.execution.validate).toHaveBeenLastCalledWith(
          expect.objectContaining({ provider: "codex", modeId: "read-only" }),
        );
    } finally {
      await f.management.stop();
    }
  },
);

it("rejects explicit task modes when the bot uses its provider default", async () => {
  const f = await fixture();
  f.store.configure({ provider: "codex" });
  try {
    await expect(
      f.management.manage(
        {
          action: "saveTask",
          task: {
            id: "ceiling",
            botKey: "legacy",
            kind: "proxy",
            name: "task",
            enabled: false,
            prompt: "process",
            modeId: "full-access",
          },
        },
        "actor",
        () => true,
      ),
    ).rejects.toThrow(/Task permissions must inherit/);
  } finally {
    await f.management.stop();
  }
});

it("returns actionable permission errors over RPC and keeps management authorization immediate", async () => {
  const f = await fixture();
  f.store.configure({ provider: "codex", modeId: "read-only" });
  const emit = vi.fn();
  let allowed = true;
  const session = new WecomChannelSession({
    host: { emit },
    store: f.store,
    logger: pino({ level: "silent" }),
    management: f.management,
    actor: "actor",
    canManage: () => allowed,
  });
  const request = {
    type: "channel.wecom.manage.request" as const,
    requestId: "ceiling",
    operation: {
      action: "saveTask" as const,
      task: {
        id: "ceiling",
        botKey: "legacy",
        kind: "proxy" as const,
        name: "task",
        enabled: true,
        prompt: "process",
        modeId: "full-access",
      },
    },
  };
  try {
    await session.handleRequest(request);
    expect(emit.mock.calls[0]![0].payload.error).toMatch(
      /Task permissions must inherit.*edit the bot/,
    );
    allowed = false;
    await session.handleRequest(request);
    expect(emit.mock.calls[1]![0].payload.error).toBe("wecom_management_required");
    expect(f.execution.validate).not.toHaveBeenCalled();
  } finally {
    await f.management.stop();
  }
});

it("rechecks the bot ceiling and management authority after task validation waits", async () => {
  const f = await fixture();
  f.store.configure({ provider: "codex", modeId: "ask" });
  let allowed = true;
  const operation = {
    action: "saveTask" as const,
    task: {
      id: "ceiling",
      botKey: "legacy",
      kind: "proxy" as const,
      name: "task",
      enabled: true,
      prompt: "process",
      modeId: "ask",
    },
  };
  try {
    f.execution.validate.mockImplementation(async (input) => {
      f.store.configure({ modeId: "read-only" });
      return input;
    });
    await expect(f.management.manage(operation, "actor", () => allowed)).rejects.toThrow(
      /Task permissions must inherit/,
    );
    f.store.configure({ modeId: "ask" });
    f.execution.validate.mockImplementation(async (input) => {
      allowed = false;
      return input;
    });
    await expect(f.management.manage(operation, "actor", () => allowed)).rejects.toThrow(
      "wecom_management_required",
    );
    expect((await f.management.manage({ action: "listTasks" }, "actor", () => true)).tasks).toEqual(
      [],
    );
  } finally {
    await f.management.stop();
  }
});

it("deleting a bot removes related tasks and never changes the other bot", async () => {
  const f = await fixture();
  const saved = await f.management.manage(
    { action: "saveBot", config: { botId: "second", secret: "secret", enabled: false } },
    "actor",
    () => true,
  );
  const botKey = saved.bots[1]!.botKey;
  await f.management.manage(
    {
      action: "saveTask",
      task: { id: "task", botKey, kind: "proxy", name: "task", enabled: false, prompt: "process" },
    },
    "actor",
    () => true,
  );
  const result = await f.management.manage({ action: "deleteBot", botKey }, "actor", () => true);
  expect(result.tasks).toEqual([]);
  expect(result.bots.map((bot) => bot.config?.botId)).toEqual(["legacy"]);
  expect(await readFile(f.store.getFilePath(), "utf8")).toContain("legacy-secret");
  await f.management.stop();
});
