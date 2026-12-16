import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { LarkChannelStore } from "./lark-channel-store.js";

describe("LarkChannelStore", () => {
  let paseoHome: string;
  let store: LarkChannelStore;

  beforeEach(async () => {
    paseoHome = await mkdtemp(path.join(tmpdir(), "paseo-lark-channel-"));
    store = await LarkChannelStore.open({ paseoHome, logger: pino({ level: "silent" }) });
  });

  afterEach(async () => {
    await rm(paseoHome, { recursive: true, force: true });
  });

  test("persists independent prompt settings, preserves omitted updates, and supports clearing", async () => {
    const first = await store.configure({ createNew: true, name: "first" });
    const second = await store.configure({ createNew: true, name: "second" });
    const settings = {
      customPrompt: "提取={{value}}",
      includeCurrentMessage: false,
      includeInvocationContext: false,
      promptVariables: [{ name: "value", type: "regex" as const, pattern: "(.*)" }],
    };
    await store.configure({ botId: first.id, ...settings });
    await store.configure({ botId: first.id, name: "renamed" });
    const reopened = await LarkChannelStore.open({ paseoHome, logger: pino({ level: "silent" }) });
    expect(reopened.getStatus().bots.find((bot) => bot.id === first.id)).toMatchObject(settings);
    expect(reopened.getConfig(second.id).customPrompt).toBeUndefined();
    await reopened.configure({ botId: first.id, customPrompt: "", promptVariables: [] });
    expect(reopened.getConfig(first.id)).toMatchObject({ customPrompt: "", promptVariables: [] });
  });

  test("persists independent reply modes, preserves omitted updates, and defaults legacy bots to topics", async () => {
    const first = await store.configure({ createNew: true, name: "first" });
    const second = await store.configure({ createNew: true, name: "second" });
    expect(store.getStatus().bots.map((bot) => bot.replyMode)).toEqual(["thread", "thread"]);
    await store.configure({ botId: first.id, replyMode: "direct" });
    await store.configure({ botId: first.id, name: "renamed" });
    const reopened = await LarkChannelStore.open({ paseoHome, logger: pino({ level: "silent" }) });
    expect(reopened.getStatus().bots.find((bot) => bot.id === first.id)?.replyMode).toBe("direct");
    expect(reopened.getStatus().bots.find((bot) => bot.id === second.id)?.replyMode).toBe("thread");
    const payload = JSON.parse(await readFile(store.getFilePath(), "utf8"));
    expect(payload.bots[0].config.replyMode).toBe("direct");
    delete payload.bots[0].config.replyMode;
    await writeFile(store.getFilePath(), JSON.stringify(payload));
    const legacy = await LarkChannelStore.open({ paseoHome, logger: pino({ level: "silent" }) });
    expect(legacy.getStatus().bots[0]?.replyMode).toBe("thread");
  });

  test("persists independent bot retention settings and defaults legacy bots to one day", async () => {
    const first = await store.configure({ createNew: true, name: "first" });
    const second = await store.configure({ createNew: true, name: "second" });
    expect(store.getStatus().bots[0]).toMatchObject({
      autoArchiveAgent: false,
      autoDeleteAgent: false,
      autoArchiveDays: 1,
    });
    await store.configure({
      botId: first.id,
      autoArchiveAgent: false,
      autoDeleteAgent: true,
      autoArchiveDays: 0,
    });
    await store.configure({ botId: first.id, name: "renamed" });
    const reopened = await LarkChannelStore.open({ paseoHome, logger: pino({ level: "silent" }) });
    expect(reopened.getStatus().bots[0]).toMatchObject({
      autoArchiveAgent: false,
      autoDeleteAgent: true,
      autoArchiveDays: 0,
    });
    expect(reopened.getBotRetentionSettings(first.id)).toMatchObject({
      id: first.id,
      autoArchiveAgent: false,
      autoDeleteAgent: true,
      autoArchiveDays: 0,
    });
    const settings = reopened.getBotRetentionSettings(first.id)!;
    settings.target.cwd = "/modified";
    expect(reopened.getBotRetentionSettings(first.id)?.target.cwd).toBeNull();
    expect(reopened.getBotRetentionSettings("missing")).toBeNull();
    expect(reopened.getStatus().bots[1]).toMatchObject({
      id: second.id,
      autoArchiveAgent: false,
      autoDeleteAgent: false,
      autoArchiveDays: 1,
    });
    await expect(reopened.configure({ botId: first.id, autoArchiveAgent: true })).rejects.toThrow(
      "自动归档与自动删除只能选择一个",
    );
    expect(reopened.getStatus().bots[0]?.autoDeleteAgent).toBe(true);
    const payload = JSON.parse(await readFile(store.getFilePath(), "utf8"));
    expect(payload.bots[0].config.autoArchiveDays).toBe(0);
    delete payload.bots[0].config.autoArchiveDays;
    delete payload.bots[0].config.autoDeleteAgent;
    delete payload.bots[0].config.autoArchiveAgent;
    await writeFile(store.getFilePath(), JSON.stringify(payload));
    const legacy = await LarkChannelStore.open({ paseoHome, logger: pino({ level: "silent" }) });
    expect(legacy.getStatus().bots[0]).toMatchObject({
      autoArchiveAgent: false,
      autoDeleteAgent: false,
      autoArchiveDays: 1,
    });
  });

  test("defaults bot evaluations off and persists independent preferences across reopening", async () => {
    const first = await store.configure({ createNew: true, name: "first" });
    const second = await store.configure({ createNew: true, name: "second" });
    expect(store.getStatus().bots.map((bot) => bot.answerEvaluationEnabled)).toEqual([
      false,
      false,
    ]);
    await store.configure({ botId: first.id, answerEvaluationEnabled: true });
    await store.configure({ botId: first.id, name: "renamed" });
    expect(
      JSON.parse(await readFile(store.getFilePath(), "utf8")).bots[0].config
        .answerEvaluationEnabled,
    ).toBe(true);
    const reopened = await LarkChannelStore.open({ paseoHome, logger: pino({ level: "silent" }) });
    expect(reopened.getStatus().bots.map((bot) => bot.answerEvaluationEnabled)).toEqual([
      true,
      false,
    ]);
    await reopened.configure({ botId: first.id, answerEvaluationEnabled: false });
    await reopened.configure({ botId: second.id, answerEvaluationEnabled: true });
    expect(reopened.getStatus().bots.map((bot) => bot.answerEvaluationEnabled)).toEqual([
      false,
      true,
    ]);
  });

  test("loads legacy bot configurations with direct evaluations disabled", async () => {
    await store.configure({ name: "legacy" });
    const payload = JSON.parse(await readFile(store.getFilePath(), "utf8"));
    delete payload.bots[0].config.answerEvaluationEnabled;
    await writeFile(store.getFilePath(), JSON.stringify(payload));
    const reopened = await LarkChannelStore.open({ paseoHome, logger: pino({ level: "silent" }) });
    expect(reopened.getStatus().bots[0]?.answerEvaluationEnabled).toBe(false);
  });

  test("persists secrets but returns only redacted status", async () => {
    await store.configure({
      appId: "cli_test",
      appSecret: "secret",
      encryptKey: "encrypt",
      verificationToken: "token",
      substitute: {
        enabled: true,
        openId: " ou_alice ",
        name: " Alice ",
      },
      target: {
        kind: "workspace",
        provider: "claude",
        model: "sonnet",
        modeId: "accept-edits",
        thinkingOptionId: "high",
        cwd: "/repo/app",
        workspaceId: "ws-1",
        projectId: "prj-support",
      },
    });

    const status = store.getStatus();
    expect(status).toMatchObject({
      activeBotId: expect.any(String),
      appId: "cli_test",
      hasAppSecret: true,
      hasEncryptKey: true,
      hasVerificationToken: true,
      target: {
        kind: "workspace",
        provider: "claude",
        model: "sonnet",
        modeId: "accept-edits",
        thinkingOptionId: "high",
        cwd: "/repo/app",
        workspaceId: "ws-1",
        projectId: "prj-support",
      },
      substitute: {
        enabled: true,
        openId: "ou_alice",
        name: "Alice",
      },
    });
    expect(status.bots).toHaveLength(1);
    expect(status.bots[0]).toMatchObject({ appId: "cli_test" });
    expect(JSON.stringify(status)).not.toContain("secret");
    expect(JSON.stringify(status)).not.toContain("encrypt");
    expect(JSON.stringify(status)).not.toContain("token");

    const raw = await readFile(store.getFilePath(), "utf8");
    expect(raw).toContain("secret");
    expect(raw).toContain("ou_alice");
  });

  test("omitted secret fields preserve existing values", async () => {
    await store.configure({ appId: "cli_test", appSecret: "secret" });
    await store.configure({ appId: "cli_next" });

    const payload = store.getPayload();
    expect(payload.bots[0]?.config.appId).toBe("cli_next");
    expect(payload.bots[0]?.config.appSecret).toBe("secret");
  });

  test("requires an Open ID when substitute mode is enabled", async () => {
    await expect(
      store.configure({
        substitute: {
          enabled: true,
          openId: " ",
          name: "Alice",
        },
      }),
    ).rejects.toThrow("Substitute Open ID is required");
  });

  test("persists a team target", async () => {
    await store.configure({
      target: {
        kind: "team",
        teamId: "team-delivery",
        provider: "claude",
        model: "sonnet",
        modeId: "accept-edits",
        thinkingOptionId: "high",
        cwd: "/repo/app",
        workspaceId: "ws-1",
      },
    });

    expect(store.getStatus().target).toEqual({
      kind: "team",
      teamId: "team-delivery",
      provider: "claude",
      model: "sonnet",
      modeId: "accept-edits",
      thinkingOptionId: "high",
      cwd: "/repo/app",
      workspaceId: "ws-1",
    });
  });

  test("approves and revokes pending pairings", async () => {
    const bot = await store.configure({ name: "Support bot" });
    const pairing = await store.upsertPendingPairing(bot.id, {
      openId: "ou_1",
      unionId: null,
      chatId: "oc_1",
      displayName: "Alice",
      createdAt: "2026-01-01T00:00:00.000Z",
      expiresAt: "2026-01-01T00:15:00.000Z",
    });

    const user = await store.approvePairing(bot.id, pairing.code, "2026-01-01T00:01:00.000Z");
    expect(user?.displayName).toBe("Alice");
    expect(store.getStatus().pendingPairings).toEqual([]);
    expect(store.getStatus().authorizedUsers).toHaveLength(1);

    expect(await store.revokeUser(bot.id, user!.id)).toBe(true);
    expect(store.getStatus().authorizedUsers).toEqual([]);
  });

  test("finds the authorized human for a bot turn in the same chat", async () => {
    const bot = await store.configure({ name: "Support bot" });
    const pairing = await store.upsertPendingPairing(bot.id, {
      openId: "ou_alice",
      unionId: "on_alice",
      chatId: "oc_team",
      displayName: "Alice",
      createdAt: "2026-01-01T00:00:00.000Z",
      expiresAt: "2026-01-01T00:15:00.000Z",
    });
    const user = await store.approvePairing(bot.id, pairing.code, "2026-01-01T00:01:00.000Z");

    expect(store.findAuthorizedUserByChat(bot.id, "oc_team")).toEqual(user);
    expect(store.findAuthorizedUserByChat(bot.id, "oc_other")).toBeNull();
  });

  test("records conversations by Lark thread", async () => {
    const bot = await store.configure({ name: "Support bot" });
    await store.recordThreadConversation(bot.id, {
      chatId: "oc_1",
      threadId: "om_thread_1",
      rootMessageId: "om_root_1",
      userId: "user-1",
      agentId: "agent-1",
      title: "Release plan",
      now: "2026-01-01T00:00:00.000Z",
    });

    expect(store.findConversationByThread(bot.id, "oc_1", "om_thread_1")).toMatchObject({
      agentId: "agent-1",
      title: "Release plan",
      lastOutboundAt: null,
    });

    await store.markConversationOutbound(
      bot.id,
      "agent-1",
      "oc_1",
      "om_thread_1",
      "2026-01-01T00:02:00.000Z",
    );

    expect(store.findConversationByThread(bot.id, "oc_1", "om_thread_1")?.lastOutboundAt).toBe(
      "2026-01-01T00:02:00.000Z",
    );
  });

  test("persists claimed incoming events across store restarts", async () => {
    const bot = await store.configure({ name: "Support bot" });

    expect(await store.claimIncomingEvent(bot.id, "om_message_1", "2026-01-01T00:00:00.000Z")).toBe(
      true,
    );

    const restartedStore = await LarkChannelStore.open({
      paseoHome,
      logger: pino({ level: "silent" }),
    });
    expect(
      await restartedStore.claimIncomingEvent(bot.id, "om_message_1", "2026-01-01T00:01:00.000Z"),
    ).toBe(false);
    expect(
      await restartedStore.claimIncomingEvent(bot.id, "om_message_2", "2026-01-01T00:01:00.000Z"),
    ).toBe(true);
  });

  test("allows a claimed incoming event again after retention expires", async () => {
    const bot = await store.configure({ name: "Support bot" });

    expect(await store.claimIncomingEvent(bot.id, "om_message_1", "2026-01-01T00:00:00.000Z")).toBe(
      true,
    );
    expect(await store.claimIncomingEvent(bot.id, "om_message_1", "2026-01-09T00:00:00.000Z")).toBe(
      true,
    );
  });

  test("migrates version 3 stores with an empty processed event history", async () => {
    const filePath = store.getFilePath();
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(
      filePath,
      JSON.stringify({
        version: 3,
        activeBotId: "bot-1",
        bots: [
          {
            id: "bot-1",
            name: "Support bot",
            config: {
              enabled: true,
              appId: "cli_test",
              appSecret: "secret",
              encryptKey: null,
              verificationToken: null,
              domain: "feishu",
              target: {
                kind: "workspace",
                provider: "claude",
                model: null,
                cwd: "/repo",
                workspaceId: null,
              },
            },
            authorizedUsers: [],
            pendingPairings: [],
            conversations: [],
          },
        ],
      }),
    );

    const migratedStore = await LarkChannelStore.open({
      paseoHome,
      logger: pino({ level: "silent" }),
    });
    expect(migratedStore.getPayload()).toMatchObject({
      version: 5,
      activeBotId: "bot-1",
      bots: [
        {
          id: "bot-1",
          processedEvents: [],
          config: {
            substitute: {
              enabled: false,
              openId: null,
              name: null,
            },
          },
        },
      ],
    });
    expect(
      await migratedStore.claimIncomingEvent("bot-1", "om_message_1", "2026-01-01T00:00:00.000Z"),
    ).toBe(true);
  });

  test("migrates version 4 stores without losing processed event history", async () => {
    const filePath = store.getFilePath();
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(
      filePath,
      JSON.stringify({
        version: 4,
        activeBotId: "bot-1",
        bots: [
          {
            id: "bot-1",
            name: "Support bot",
            config: {
              enabled: true,
              appId: "cli_test",
              appSecret: "secret",
              encryptKey: null,
              verificationToken: null,
              domain: "feishu",
              target: {
                kind: "workspace",
                provider: "claude",
                model: null,
                cwd: "/repo",
                workspaceId: null,
              },
            },
            authorizedUsers: [],
            pendingPairings: [],
            conversations: [],
            processedEvents: [
              {
                key: "om_message_1",
                processedAt: "2026-01-01T00:00:00.000Z",
              },
            ],
          },
        ],
      }),
    );

    const migratedStore = await LarkChannelStore.open({
      paseoHome,
      logger: pino({ level: "silent" }),
    });
    expect(migratedStore.getPayload()).toMatchObject({
      version: 5,
      bots: [
        {
          config: {
            substitute: {
              enabled: false,
              openId: null,
              name: null,
            },
          },
          processedEvents: [
            {
              key: "om_message_1",
              processedAt: "2026-01-01T00:00:00.000Z",
            },
          ],
        },
      ],
    });
  });

  test("stores multiple bot configurations independently", async () => {
    const first = await store.configure({
      createNew: true,
      name: "Settlement bot",
      appId: "cli_settle",
      appSecret: "secret-1",
    });
    const second = await store.configure({
      createNew: true,
      name: "Ops bot",
      appId: "cli_ops",
      appSecret: "secret-2",
    });

    expect(first.id).not.toBe(second.id);
    expect(store.getStatus().activeBotId).toBe(second.id);
    expect(store.getStatus().bots.map((bot) => bot.appId)).toEqual(["cli_settle", "cli_ops"]);

    await store.configure({ botId: first.id, name: "Settlement bot v2", appId: "cli_settle_v2" });
    const status = store.getStatus();
    expect(status.activeBotId).toBe(first.id);
    expect(status.bots.find((bot) => bot.id === first.id)).toMatchObject({
      name: "Settlement bot v2",
      appId: "cli_settle_v2",
      hasAppSecret: true,
    });
    expect(status.bots.find((bot) => bot.id === second.id)).toMatchObject({
      name: "Ops bot",
      appId: "cli_ops",
    });

    expect(await store.deleteBot(first.id)).toBe(true);
    expect(store.getStatus().bots.map((bot) => bot.id)).toEqual([second.id]);
  });
});
