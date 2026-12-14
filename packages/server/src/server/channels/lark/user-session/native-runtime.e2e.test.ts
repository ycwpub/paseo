import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { createTestPaseoDaemon } from "../../../test-utils/paseo-daemon.js";
import { createTestAgentClients } from "../../../test-utils/fake-agent-client.js";
import { DaemonClient } from "../../../test-utils/daemon-client.js";
import {
  createPersistedProjectRecord,
  createPersistedWorkspaceRecord,
} from "../../../workspace-registry.js";
import { generateProjectId, generateWorkspaceId } from "../../../workspace-registry-model.js";
import { LarkChannelService } from "../lark-channel-service.js";
import { LarkSubstituteTaskStore } from "../lark-substitute-task-store.js";
import { LarkProtocolClient, type LarkProtocolClientHandlers } from "./protocol/client.js";
import { LarkUserStore } from "./store.js";
import { LarkUserModeInputSchema } from "@getpaseo/protocol/channel/lark/user-identity";

it("real daemon RPC, native AgentManager, Project, review delivery and SQLite survive a private-store reopen", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "paseo-personal-native-"));
  const home = path.join(root, ".paseo"),
    cwd = path.join(root, "project");
  const projectId = generateProjectId(),
    workspaceId = generateWorkspaceId(),
    timestamp = new Date().toISOString();
  await mkdir(cwd, { recursive: true });
  await mkdir(path.join(home, "projects"), { recursive: true });
  await writeFile(
    path.join(home, "projects", "projects.json"),
    JSON.stringify([
      createPersistedProjectRecord({
        projectId,
        rootPath: cwd,
        kind: "non_git",
        displayName: "Personal native",
        createdAt: timestamp,
        updatedAt: timestamp,
      }),
    ]),
  );
  await writeFile(
    path.join(home, "projects", "workspaces.json"),
    JSON.stringify([
      createPersistedWorkspaceRecord({
        projectId,
        workspaceId,
        cwd,
        kind: "directory",
        displayName: "Personal native",
        createdAt: timestamp,
        updatedAt: timestamp,
        background: false,
      }),
    ]),
  );
  const channels: LarkChannelService[] = [];
  let handlers!: LarkProtocolClientHandlers;
  const originalStart = LarkChannelService.prototype.start;
  const capture = vi
    .spyOn(LarkChannelService.prototype, "start")
    .mockImplementation(async function () {
      channels.push(this);
      await originalStart.call(this);
    });
  const start = vi.spyOn(LarkProtocolClient.prototype, "start").mockImplementation((h) => {
    handlers = h;
    h.onStatus({ state: "connected" });
  });
  const stop = vi.spyOn(LarkProtocolClient.prototype, "stop").mockImplementation(() => undefined);
  const sync = vi.spyOn(LarkProtocolClient.prototype, "syncRecent").mockResolvedValue(0);
  const chats = vi.spyOn(LarkProtocolClient.prototype, "listChats").mockResolvedValue([
    {
      id: "10",
      name: "同事",
      type: 1,
      memberCount: 2,
      userCount: 2,
      chatMode: 1,
      lastMessagePosition: 1,
      avatarUrl: "",
      updateTime: Date.parse("2026-12-11T08:00:00Z"),
    },
    {
      id: "20",
      name: "旧群",
      type: 2,
      memberCount: 5,
      userCount: 5,
      chatMode: 1,
      lastMessagePosition: 1,
      avatarUrl: "",
      updateTime: Date.parse("2026-12-01T08:00:00Z"),
    },
  ]);
  const lookup = vi
    .spyOn(LarkProtocolClient.prototype, "lookup")
    .mockResolvedValue({ chats: new Map(), chatters: new Map() });
  const history = vi.spyOn(LarkProtocolClient.prototype, "history").mockResolvedValue([]);
  const send = vi
    .spyOn(LarkProtocolClient.prototype, "sendText")
    .mockResolvedValue({ messageId: "999" });
  let host: Awaited<ReturnType<typeof createTestPaseoDaemon>> | undefined,
    client: DaemonClient | undefined;
  try {
    host = await createTestPaseoDaemon({
      paseoHomeRoot: root,
      staticDir: cwd,
      cleanup: false,
      agentClients: createTestAgentClients(),
      mcpEnabled: false,
      pluginsEnabled: false,
    });
    const channel = channels[0]!;
    client = new DaemonClient({ url: `ws://127.0.0.1:${host.port}/ws` });
    await client.connect();
    expect(client.getLastServerInfoMessage()?.features?.larkUserIdentity).toBe(true);
    expect(client.getLastServerInfoMessage()?.features?.larkUnifiedTasks).toBe(true);
    expect((await client.manageLarkUserIdentity({ op: "list" })).accounts).toEqual([]);
    const botStore = (channel as unknown as { substituteTaskStore: LarkSubstituteTaskStore })
      .substituteTaskStore;
    const botTask = await botStore.enqueue(
      {
        modeId: "isolated-mode",
        modeName: "隔离机器人",
        botId: "isolated-bot",
        source: "group_listener",
        chatId: "isolated-chat",
        chatName: null,
        messageId: "isolated-message",
        senderOpenId: "sender",
        senderName: null,
        content: "隔离审核验证",
        scheduledAt: null,
      },
      timestamp,
    );
    await botStore.stageReview(botTask.id, "机器人待审核草稿", {
      fingerprint: "private-fingerprint",
      appId: "isolated-app",
      openId: "isolated-owner",
      sourceChatId: "isolated-chat",
      sourceMessageId: "isolated-message",
      targetChatId: "isolated-chat",
      replyMessageId: "isolated-message",
      direct: false,
      createThread: true,
      privateSource: false,
      mentionOpenId: null,
    });
    const botSave = await client.reviewLarkSubstituteTask(
      "isolated-mode",
      botTask.id,
      "save",
      "保存后的机器人草稿",
    );
    expect(botSave.error).toBeNull();
    expect(botSave.tasks[0]?.draft).toBe("保存后的机器人草稿");
    expect(JSON.stringify(botSave)).not.toContain("private-fingerprint");
    expect((await LarkSubstituteTaskStore.open(home)).get(botTask.id)?.draft).toBe(
      "保存后的机器人草稿",
    );
    expect(
      (await client.reviewLarkSubstituteTask("foreign-mode", botTask.id, "discard")).error,
    ).toBeTruthy();
    expect(
      (await client.reviewLarkSubstituteTask("isolated-mode", botTask.id, "discard")).error,
    ).toBeNull();
    expect(botStore.get(botTask.id)?.status).toBe("discarded");
    const account = await channel.userIdentity.store.connect({
      account: { userId: "1", name: "本人" },
      credentials: {
        region: "feishu",
        userId: "1",
        cookies: { session: "isolated-only-secret" },
        savedAt: 1,
        appKey: "key",
        csrfToken: "csrf",
        deviceId: "d",
        webAppId: "1",
      },
    });
    const saved = await client.manageLarkUserIdentity({
      op: "save",
      mode: LarkUserModeInputSchema.parse({
        identityType: "user",
        accountId: account.id,
        name: "Native personal",
        enabled: true,
        triggerPrefix: "ai",
        contextMessages: 0,
        target: { kind: "workspace", provider: "claude", cwd, workspaceId, projectId },
      }),
    });
    expect(saved.error).toBeNull();
    expect(JSON.stringify(saved)).not.toContain("isolated-only-secret");
    const chatRange = {
      startTime: "2026-12-11T00:00:00.000Z",
      endTime: "2026-12-11T23:59:59.000Z",
    };
    const directory = await client.manageLarkUserIdentity({
      op: "chats",
      accountId: account.id,
      ...chatRange,
    });
    expect(directory.error).toBeNull();
    expect(directory.chats).toMatchObject([
      { id: "10", name: "同事", updatedAt: "2026-12-11T08:00:00.000Z" },
    ]);
    expect(directory.chats).toHaveLength(1);
    expect(directory.chatQuery).toEqual({ ...chatRange, complete: true, missingTimeCount: 0 });
    expect(
      (await client.manageLarkUserIdentity({ op: "chats", accountId: account.id })).chats,
    ).toHaveLength(2);
    expect(send).not.toHaveBeenCalled();
    const incoming = {
      messageId: "11",
      chatId: "10",
      fromId: "2",
      type: 4,
      chatType: 1,
      content: "ai 说明本地验证结果",
      createTime: Date.now(),
      position: 11,
      cid: "",
      atUserIds: [],
      atMe: false,
      rootId: "",
      parentId: "",
      threadId: "",
      raw: { fixture: "native" },
    };
    // Personal slash commands are exclusive even when an old task prefix matches.
    await handlers.onMessage({ ...incoming, messageId: "10", content: "/ai 旧触发消息" });
    expect(channel.userIdentity.store.tasks()).toEqual([]);
    expect(send).not.toHaveBeenCalled();
    await handlers.onMessage(incoming);
    expect(channel.userIdentity.store.tasks()).toHaveLength(1);
    await vi.waitFor(() => expect(channel.userIdentity.store.tasks()[0]?.status).toBe("review"), {
      timeout: 15000,
    });
    const task = channel.userIdentity.store.tasks()[0]!;
    expect(send).not.toHaveBeenCalled();
    const agent = host.daemon.agentManager.getAgent(task.agentId!)!;
    expect(agent.workspaceId).toBe(workspaceId);
    expect(agent.background).toBe(false);
    expect(agent.labels).toMatchObject({
      "lark.identityType": "user",
      "lark.userModeId": saved.modes[0]!.id,
    });
    expect(
      (await client.manageLarkUserIdentity({ op: "tasks", modeId: saved.modes[0]!.id })).tasks?.[0]
        ?.draft,
    ).toBeTruthy();
    const review = {
      op: "review" as const,
      taskId: task.id,
      decision: "send" as const,
      body: "人工审核后的回答",
    };
    expect(
      (
        await client.manageLarkUserIdentity({
          op: "save_draft",
          taskId: task.id,
          body: "持久保存的审核草稿",
        })
      ).error,
    ).toBeNull();
    const beforeReview = new LarkUserStore(home);
    await beforeReview.initialize();
    expect(beforeReview.task(task.id)?.draft).toBe("持久保存的审核草稿");
    expect(
      (
        await client.manageLarkUserIdentity({
          op: "task_batch",
          modeId: saved.modes[0]!.id,
          taskIds: [task.id, "foreign"],
          operation: "delete",
        })
      ).error,
    ).toBeTruthy();
    expect(channel.userIdentity.store.task(task.id)?.status).toBe("review");
    const results = await Promise.all([
      client.manageLarkUserIdentity(review),
      client.manageLarkUserIdentity(review),
    ]);
    expect(results.every((r) => r.error === null)).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0].text).toContain("人工审核后的回答");
    await host.daemon.agentManager.flush();
    const persisted = await host.daemon.agentStorage.get(task.agentId!);
    expect(persisted?.workspaceId).toBe(workspaceId);
    const file = channel.userIdentity.store.filePath;
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    const reopened = new LarkUserStore(home);
    await reopened.initialize();
    expect(reopened.task(task.id)?.status).toBe("sent");
    expect(reopened.task(task.id)?.delivery?.messageId).toBe("999");
    const db = new DatabaseSync(path.join(home, "paseo.db"), { readOnly: true });
    let rows: number;
    try {
      rows = (
        db
          .prepare(
            "SELECT count(*) AS n FROM timeline_rows r JOIN timeline_scopes s ON s.id = r.scope_id WHERE s.agent_id = ?",
          )
          .get(task.agentId) as { n: number }
      ).n;
    } finally {
      db.close();
    }
    expect(rows).toBeGreaterThan(0);
    expect(
      JSON.parse(await readFile(path.join(home, "projects", "projects.json"), "utf8"))[0].projectId,
    ).toBe(projectId);
    await writeFile(
      "/private/tmp/paseo-unified-tasks-native-evidence-20261212.json",
      JSON.stringify(
        {
          daemonPort: host.port,
          projectId,
          workspaceId,
          agentId: agent.id,
          timelineRows: rows,
          privateFileMode: "0600",
          draft: task.draft,
          deliveries: send.mock.calls.length,
          persistedStatus: reopened.task(task.id)?.status,
          realFeishu: false,
        },
        null,
        2,
      ),
    );
    expect(
      (await client.manageLarkUserIdentity({ op: "logout", accountId: account.id })).error,
    ).toBeNull();
    expect(await readFile(file, "utf8")).not.toContain("isolated-only-secret");
  } finally {
    await client?.close();
    await host?.close();
    [capture, start, stop, sync, chats, lookup, history, send].forEach((spy) => spy.mockRestore());
    await rm(root, { recursive: true, force: true });
  }
}, 30000);
