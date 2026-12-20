import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  DEFAULT_LARK_SUBSTITUTE_CUSTOM_PROMPT,
  DEFAULT_LARK_SUBSTITUTE_DELAY_SECONDS,
  DEFAULT_LARK_SUBSTITUTE_PRIVATE_SCAN_EXCLUDE_RECENT_MINUTES,
} from "@getpaseo/protocol/messages";
import type { StoredLarkChannelBot } from "./lark-channel-store.js";
import { LarkSubstituteModeStore } from "./lark-substitute-mode-store.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), "paseo-lark-substitute-"));
  tempDirs.push(directory);
  return directory;
}

function legacyBot(): StoredLarkChannelBot {
  return {
    id: "bot-1",
    name: "研发机器人",
    config: {
      enabled: true,
      appId: "cli_test",
      appSecret: "secret",
      encryptKey: null,
      verificationToken: null,
      domain: "feishu",
      target: {
        kind: "assistant",
        assistantId: "assistant-1",
        provider: "aiden_codex",
        model: "gpt-5.5",
        cwd: "/repo",
        workspaceId: null,
      },
      substitute: {
        enabled: true,
        openId: "ou_user",
        name: "张三",
      },
    },
    authorizedUsers: [],
    pendingPairings: [],
    conversations: [],
    processedEvents: [],
  };
}

afterEach(() => {
  for (const directory of tempDirs.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("LarkSubstituteModeStore", () => {
  test("moves legacy chat and prefix constraints into editable whitelist trees", async () => {
    const home = createTempDir();
    const store = await LarkSubstituteModeStore.open(home);
    const audienceAllowTree = {
      id: "audience",
      type: "leaf" as const,
      scope: "conversation" as const,
      rule: { id: "all", type: "all" as const },
    };
    const messageAllowTree = {
      id: "message",
      type: "leaf" as const,
      scope: "message" as const,
      rule: { id: "work", type: "contains" as const, value: "工作" },
    };
    const mode = await store.create(
      {
        name: "personal",
        enabled: true,
        botId: "",
        readIdentity: { type: "user", accountId: "account" },
        replyIdentity: { type: "user", accountId: "account" },
        listenChats: ["100", "200"],
        triggerPrefix: "/ai",
        audienceAllowTree,
        messageAllowTree,
        disclosure: { enabled: true, prompt: "替身" },
        target: { kind: "workspace", cwd: "/repo", workspaceId: null },
      },
      "2026-12-12T00:00:00.000Z",
    );
    expect(mode.listenChats).toEqual([]);
    expect(mode.triggerPrefix).toBe("");
    expect(mode.audienceAllowTree).toMatchObject({
      type: "and",
      children: [
        audienceAllowTree,
        {
          type: "leaf",
          scope: "conversation",
          rule: { type: "python", script: 'result = value in ["100","200"]' },
        },
      ],
    });
    expect(mode.messageAllowTree).toMatchObject({
      type: "and",
      children: [
        messageAllowTree,
        {
          type: "leaf",
          scope: "message",
          rule: { type: "python", script: 'result = message_text.strip().startswith("/ai")' },
        },
      ],
    });
    expect((await LarkSubstituteModeStore.open(home)).get(mode.id)).toEqual(mode);
    const saved = JSON.parse(readFileSync(store.getFilePath(), "utf8"));
    expect(saved.modes[0]).toEqual(mode);
    saved.modes[0] = {
      ...mode,
      listenChats: ["300"],
      triggerPrefix: "/new",
      audienceAllowTree,
      messageAllowTree,
    };
    writeFileSync(store.getFilePath(), JSON.stringify(saved));
    const reopened = await LarkSubstituteModeStore.open(home);
    const loaded = reopened.get(mode.id)!;
    expect(loaded.listenChats).toEqual([]);
    expect(loaded.triggerPrefix).toBe("");
    expect(JSON.stringify(loaded.audienceAllowTree)).toContain("300");
    expect(JSON.parse(readFileSync(store.getFilePath(), "utf8")).modes[0]).toEqual(loaded);
    const updated = await reopened.update(
      mode.id,
      { ...loaded, audienceAllowTree: null, messageAllowTree: null },
      "2026-12-12T01:00:00.000Z",
    );
    expect(updated?.messageAllowTree).toBeNull();
    expect((await LarkSubstituteModeStore.open(home)).get(mode.id)).toEqual(updated);
  });

  test("keeps each mode in place across toggles, edits and restart", async () => {
    const home = createTempDir();
    const store = await LarkSubstituteModeStore.open(home);
    const modes = await Promise.all(
      [0, 1, 2].map(
        async (index) =>
          await store.create(
            {
              name: `mode-${index}`,
              enabled: true,
              botId: "bot-1",
              disclosure: { enabled: true, prompt: "【替身回复】" },
              target: { kind: "workspace", cwd: "/repo", workspaceId: null },
            },
            `2026-12-04T00:00:0${index}.000Z`,
          ),
      ),
    );
    const initial = store.list();
    const target = initial[1]!;
    expect(initial.map((mode) => mode.id)).toEqual(modes.toReversed().map((mode) => mode.id));

    for (const [index, enabled] of [false, true, false].entries()) {
      await store.setEnabled(store.list()[1]!.id, enabled, `2026-12-04T01:00:0${index}.000Z`);
      expect(store.list()).toEqual(
        initial.map((mode) =>
          mode.id === target.id
            ? { ...mode, enabled, updatedAt: `2026-12-04T01:00:0${index}.000Z` }
            : mode,
        ),
      );
    }
    const edited = await store.update(
      target.id,
      { ...store.get(target.id)!, name: "edited" },
      "2026-12-04T02:00:00.000Z",
    );
    const expected = initial.map((mode) => (mode.id === target.id ? edited : mode));
    expect(store.list()).toEqual(expected);
    expect((await LarkSubstituteModeStore.open(home)).list()).toEqual(expected);
  });

  test("migrates each legacy bot configuration exactly once", async () => {
    const paseoHome = createTempDir();
    const store = await LarkSubstituteModeStore.open(paseoHome);
    await store.migrateLegacyBots([legacyBot()], "2026-09-04T00:00:00.000Z");
    await store.migrateLegacyBots([legacyBot()], "2026-09-04T01:00:00.000Z");

    expect(store.list()).toEqual([
      expect.objectContaining({
        id: "legacy-bot-1",
        name: "研发机器人 的替身模式",
        enabled: true,
        botId: "bot-1",
        privateScan: {
          enabled: true,
          intervalMinutes: 30,
          lookbackMinutes: 60,
          excludeRecentMinutes: DEFAULT_LARK_SUBSTITUTE_PRIVATE_SCAN_EXCLUDE_RECENT_MINUTES,
        },
        customPrompt: DEFAULT_LARK_SUBSTITUTE_CUSTOM_PROMPT,
        delaySeconds: DEFAULT_LARK_SUBSTITUTE_DELAY_SECONDS,
        autoArchiveAgent: false,
        allowlist: [{ id: "legacy-bot-1-allow-all", type: "all" }],
      }),
    ]);
    expect(
      JSON.parse(
        readFileSync(path.join(paseoHome, "channels", "lark-substitute-modes.json"), "utf8"),
      ),
    ).toMatchObject({ version: 4, migratedLegacyBotIds: ["bot-1"] });
  });

  test("creates, updates, toggles and deletes an independent mode", async () => {
    const store = await LarkSubstituteModeStore.open(createTempDir());
    const created = await store.create(
      {
        name: "工作替身",
        enabled: true,
        botId: "bot-1",
        privateScan: {
          enabled: true,
          intervalMinutes: 30,
          lookbackMinutes: 60,
          excludeRecentMinutes: 20,
        },
        disclosure: { enabled: true, prompt: "【AI 协助回答】" },
        customPrompt: "只回答研发问题",
        delaySeconds: 15,
        activeTimeRanges: [],
        allowlist: [],
        denylist: [],
        target: {
          kind: "workspace",
          provider: "aiden_codex",
          model: "gpt-5.5",
          cwd: "/repo",
          workspaceId: null,
          projectId: "prj-substitute",
        },
      },
      "2026-09-04T00:00:00.000Z",
    );

    const disabled = await store.setEnabled(created.id, false, "2026-09-04T01:00:00.000Z");
    expect(disabled?.enabled).toBe(false);
    expect(disabled?.autoArchiveAgent).toBe(false);
    expect(disabled?.target.projectId).toBe("prj-substitute");
    expect(await store.delete(created.id)).toBe(true);
    expect(store.list()).toEqual([]);
  });

  test("migrates stored Sunday weekday 0 to weekday 7", async () => {
    const paseoHome = createTempDir();
    const channelsDirectory = path.join(paseoHome, "channels");
    mkdirSync(channelsDirectory, { recursive: true });
    writeFileSync(
      path.join(channelsDirectory, "lark-substitute-modes.json"),
      JSON.stringify({
        version: 1,
        migratedLegacyBotIds: [],
        modes: [
          {
            id: "mode-1",
            name: "周日替身",
            enabled: true,
            botId: "bot-1",
            disclosure: { enabled: true, prompt: "【机器人代答】" },
            customPrompt: "",
            delaySeconds: 10,
            activeTimeRanges: [
              {
                id: "sunday",
                weekdays: [0, 1],
                startTime: "09:00",
                endTime: "18:00",
                timezone: "Asia/Shanghai",
              },
            ],
            allowlist: [],
            denylist: [],
            target: {
              kind: "workspace",
              provider: "aiden_codex",
              model: "gpt-5.5",
              cwd: "/repo",
              workspaceId: null,
            },
            createdAt: "2026-09-04T00:00:00.000Z",
            updatedAt: "2026-09-04T00:00:00.000Z",
          },
        ],
      }),
      { mode: 0o600 },
    );

    const store = await LarkSubstituteModeStore.open(paseoHome);
    expect(store.list()[0]?.activeTimeRanges[0]?.weekdays).toEqual([1, 7]);
    expect(
      JSON.parse(readFileSync(path.join(channelsDirectory, "lark-substitute-modes.json"), "utf8")),
    ).toMatchObject({ version: 4 });
  });

  test("upgrades legacy defaults without changing ordinary saved modes", async () => {
    const paseoHome = createTempDir();
    const channelsDirectory = path.join(paseoHome, "channels");
    mkdirSync(channelsDirectory, { recursive: true });
    const baseMode = {
      name: "替身",
      enabled: true,
      botId: "bot-1",
      disclosure: { enabled: true, prompt: "【机器人代答】" },
      customPrompt: "",
      delaySeconds: 0,
      activeTimeRanges: [],
      allowlist: [],
      denylist: [],
      target: {
        kind: "workspace",
        provider: "aiden_codex",
        model: "gpt-5.5",
        cwd: "/repo",
        workspaceId: null,
      },
      createdAt: "2026-09-04T00:00:00.000Z",
      updatedAt: "2026-09-04T00:00:00.000Z",
    } as const;
    writeFileSync(
      path.join(channelsDirectory, "lark-substitute-modes.json"),
      JSON.stringify({
        version: 2,
        migratedLegacyBotIds: ["bot-1"],
        modes: [
          { ...baseMode, id: "legacy-bot-1" },
          { ...baseMode, id: "mode-user-configured" },
        ],
      }),
      { mode: 0o600 },
    );

    const modes = (await LarkSubstituteModeStore.open(paseoHome)).list();
    expect(modes.find((mode) => mode.id === "legacy-bot-1")).toMatchObject({
      customPrompt: DEFAULT_LARK_SUBSTITUTE_CUSTOM_PROMPT,
      delaySeconds: DEFAULT_LARK_SUBSTITUTE_DELAY_SECONDS,
    });
    expect(modes.find((mode) => mode.id === "mode-user-configured")).toMatchObject({
      customPrompt: "",
      delaySeconds: 0,
    });
  });

  test("removes legacy identity fields and adds private scan defaults", async () => {
    const paseoHome = createTempDir();
    const channelsDirectory = path.join(paseoHome, "channels");
    mkdirSync(channelsDirectory, { recursive: true });
    writeFileSync(
      path.join(channelsDirectory, "lark-substitute-modes.json"),
      JSON.stringify({
        version: 3,
        migratedLegacyBotIds: [],
        modes: [
          {
            id: "mode-legacy-identity",
            name: "旧替身",
            enabled: true,
            botId: "bot-1",
            substituteUser: { openId: "ou_user", name: "张三", email: "a@example.com" },
            privateReplyIdentity: "user",
            groupReplyIdentity: "user",
            disclosure: { enabled: true, prompt: "【机器人代答】" },
            customPrompt: "只回答工作问题",
            delaySeconds: 60,
            activeTimeRanges: [],
            allowlist: [],
            denylist: [],
            target: {
              kind: "workspace",
              provider: "aiden_codex",
              model: "gpt-5.5",
              cwd: "/repo",
              workspaceId: null,
            },
            createdAt: "2026-09-04T00:00:00.000Z",
            updatedAt: "2026-09-04T00:00:00.000Z",
          },
        ],
      }),
      { mode: 0o600 },
    );

    const [mode] = (await LarkSubstituteModeStore.open(paseoHome)).list();
    expect(mode).toMatchObject({
      id: "mode-legacy-identity",
      privateScan: {
        enabled: true,
        intervalMinutes: 30,
        lookbackMinutes: 60,
        excludeRecentMinutes: DEFAULT_LARK_SUBSTITUTE_PRIVATE_SCAN_EXCLUDE_RECENT_MINUTES,
      },
    });
    expect(mode).not.toHaveProperty("substituteUser");
    expect(mode).not.toHaveProperty("privateReplyIdentity");
    expect(mode).not.toHaveProperty("groupReplyIdentity");

    const persisted = JSON.parse(
      readFileSync(path.join(channelsDirectory, "lark-substitute-modes.json"), "utf8"),
    ) as Record<string, unknown>;
    expect(persisted).toMatchObject({ version: 4 });
    expect(JSON.stringify(persisted)).not.toContain("substituteUser");
    expect(JSON.stringify(persisted)).not.toContain("privateReplyIdentity");
    expect(JSON.stringify(persisted)).not.toContain("groupReplyIdentity");
  });

  test("requires one provider for new candidate lists but tolerates legacy mixed lists", async () => {
    const home = createTempDir();
    const store = await LarkSubstituteModeStore.open(home);
    const mixedModels = [
      { provider: "codex", model: "a", priority: 200 },
      { provider: "claude", model: "b", priority: 100 },
    ];
    await expect(
      store.create(
        {
          name: "混合候选",
          enabled: true,
          botId: "",
          disclosure: { enabled: true, prompt: "替身" },
          target: { kind: "workspace", cwd: "/repo", workspaceId: null, models: mixedModels },
        },
        "2026-12-12T00:00:00.000Z",
      ),
    ).rejects.toThrow("同一 Provider");

    const mode = await store.create(
      {
        name: "存量替身",
        enabled: true,
        botId: "",
        disclosure: { enabled: true, prompt: "替身" },
        target: { kind: "workspace", cwd: "/repo", workspaceId: null },
      },
      "2026-12-12T00:00:00.000Z",
    );
    const file = store.getFilePath();
    const saved = JSON.parse(readFileSync(file, "utf8"));
    saved.modes[0].target.models = mixedModels;
    writeFileSync(file, JSON.stringify(saved));

    const reopened = await LarkSubstituteModeStore.open(home);
    const loaded = reopened.get(mode.id)!;
    const updated = await reopened.update(
      mode.id,
      { ...loaded, name: "改名后的存量替身" },
      "2026-12-12T01:00:00.000Z",
    );
    expect(updated?.name).toBe("改名后的存量替身");
    expect(updated?.target.models).toHaveLength(2);
  });

  test("reloads modes changed on disk into memory without reopening", async () => {
    const home = createTempDir();
    const store = await LarkSubstituteModeStore.open(home);
    const mode = await store.create(
      {
        name: "磁盘修改前",
        enabled: true,
        botId: "",
        disclosure: { enabled: true, prompt: "替身" },
        target: { kind: "workspace", cwd: "/repo", workspaceId: null },
      },
      "2026-12-12T00:00:00.000Z",
    );
    const saved = JSON.parse(readFileSync(store.getFilePath(), "utf8"));
    saved.modes[0] = { ...saved.modes[0], name: "磁盘修改后", enabled: false };
    writeFileSync(store.getFilePath(), JSON.stringify(saved));

    expect(store.get(mode.id)?.name).toBe("磁盘修改前");
    await store.reload();
    expect(store.get(mode.id)).toMatchObject({ name: "磁盘修改后", enabled: false });
  });
});
