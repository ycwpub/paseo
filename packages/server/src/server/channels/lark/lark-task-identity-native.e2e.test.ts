import { mkdtemp, readFile, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { createTestPaseoDaemon } from "../../test-utils/paseo-daemon.js";
import { createTestAgentClients } from "../../test-utils/fake-agent-client.js";
import { coordinationDirectory } from "../../model-coordination/paths.js";
import {
  defaultCoordinationConfig,
  saveCoordinationConfig,
} from "../../model-coordination/store.js";
import { DaemonClient } from "../../test-utils/daemon-client.js";
import { LarkChannelService } from "./lark-channel-service.js";
import {
  LarkProtocolClient,
  type LarkProtocolClientHandlers,
} from "./user-session/protocol/client.js";
import {
  LarkSubstituteModeCreateInputSchema,
  LarkGroupMessageProcessorCreateInputSchema,
} from "@getpaseo/protocol/messages";

it(
  "pure-user shared substitute and group tasks use foreground native agents, pinned review, and Bash never sends stdout",
  { timeout: 120000 },
  async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "lark-shared-native-"));
    const channels: LarkChannelService[] = [];
    let handlers!: LarkProtocolClientHandlers;
    const original = LarkChannelService.prototype.start;
    vi.spyOn(LarkChannelService.prototype, "start").mockImplementation(async function () {
      channels.push(this);
      await original.call(this);
    });
    vi.spyOn(LarkProtocolClient.prototype, "start").mockImplementation((h) => {
      handlers = h;
      h.onStatus({ state: "connected" });
    });
    vi.spyOn(LarkProtocolClient.prototype, "stop").mockImplementation(() => undefined);
    vi.spyOn(LarkProtocolClient.prototype, "syncRecent").mockResolvedValue(0);
    vi.spyOn(LarkProtocolClient.prototype, "listChats").mockResolvedValue([]);
    vi.spyOn(LarkProtocolClient.prototype, "lookup").mockResolvedValue({
      chats: new Map(),
      chatters: new Map(),
    });
    vi.spyOn(LarkProtocolClient.prototype, "history").mockResolvedValue([]);
    vi.spyOn(LarkProtocolClient.prototype, "recentHistory").mockResolvedValue([]);
    const send = vi
      .spyOn(LarkProtocolClient.prototype, "sendText")
      .mockResolvedValue({ messageId: "999" });
    let host: Awaited<ReturnType<typeof createTestPaseoDaemon>> | undefined;
    let client: DaemonClient | undefined;
    try {
      saveCoordinationConfig(coordinationDirectory(path.join(root, ".paseo")), {
        ...defaultCoordinationConfig(),
        enabled: false,
        autostart: false,
      });
      host = await createTestPaseoDaemon({
        paseoHomeRoot: root,
        staticDir: root,
        cleanup: false,
        agentClients: createTestAgentClients(),
        mcpEnabled: false,
        pluginsEnabled: false,
      });
      client = new DaemonClient({ url: `ws://127.0.0.1:${host.port}/ws`, appVersion: "0.19.2" });
      await client.connect();
      await client.fetchAgents({ subscribe: {} });
      expect(client.getLastServerInfoMessage()?.features?.larkTaskIdentities).toBe(true);
      const channel = channels[0]!;
      const account = await channel.userIdentity.store.connect({
        account: { userId: "1", name: "Owner" },
        credentials: {
          region: "feishu",
          userId: "1",
          cookies: { session: "isolated-only" },
          savedAt: 1,
          appKey: "key",
          csrfToken: "csrf",
          deviceId: "d",
          webAppId: "1",
        },
      });
      await channel.userIdentity.runtime.refresh();
      const identity = { type: "user" as const, accountId: account.id };
      const target = { kind: "workspace", provider: "claude", cwd: root, workspaceId: null };
      const created = await client.createLarkSubstituteMode(
        LarkSubstituteModeCreateInputSchema.parse({
          name: "Shared personal",
          botId: "",
          readIdentity: identity,
          enabled: true,
          sendMode: "review",
          maxBotDialogueRounds: 1,
          delaySeconds: 0,
          disclosure: {},
          target,
          allowlist: [{ id: "all", type: "all" }],
          listenChats: ["10"],
          triggerPrefix: "请代答",
          messageContext: {
            privatePreviousMessageCount: 0,
            groupPreviousMessageCount: 0,
            groupFollowingMessageCount: 0,
          },
        }),
      );
      expect(created.error).toBeNull();
      const mode = created.mode!;
      expect(mode.listenChats).toEqual([]);
      expect(mode.triggerPrefix).toBe("");
      expect(JSON.stringify(mode.audienceAllowTree)).toContain("10");
      expect(JSON.stringify(mode.messageAllowTree)).toContain("startswith");
      const message = (id: string, chatId: string, chatType = 1) => ({
        messageId: id,
        chatId,
        fromId: "2",
        type: 4,
        chatType,
        content: "  请代答 question from whitelist  ",
        createTime: Date.now(),
        position: Number(id),
        cid: "",
        atUserIds: [],
        atMe: false,
        rootId: "",
        parentId: "",
        threadId: "",
        raw: {},
      });
      await handlers.onMessage({ ...message("9", "10"), content: "question missing prefix" });
      await handlers.onMessage(message("8", "99"));
      expect(channel.listSubstituteTasks(mode.id)).toEqual([]);
      await channel.updateSubstituteMode(mode.id, {
        ...mode,
        readIdentity: identity,
        delaySeconds: 600,
      });
      await handlers.onMessage(message("7", "10"));
      expect(channel.listSubstituteTasks(mode.id)[0]?.status).toBe("pending");
      await handlers.onMessage({
        ...message("6", "10"),
        fromId: "1",
        content: "我已手动处理",
      });
      expect(channel.listSubstituteTasks(mode.id)[0]).toMatchObject({
        status: "skipped",
        error: "本人已手动回复，替身不再重复回答",
      });
      expect(send).not.toHaveBeenCalled();
      await handlers.onMessage({ ...message("5", "10", 2), atUserIds: ["1"], atMe: true });
      expect(
        channel.listSubstituteTasks(mode.id).find((task) => task.messageId === "5")?.status,
      ).toBe("pending");
      await handlers.onMessage({
        ...message("4", "10", 2),
        fromId: "1",
        content: "群内已处理",
      });
      expect(
        channel.listSubstituteTasks(mode.id).find((task) => task.messageId === "5")?.status,
      ).toBe("skipped");
      await channel.updateSubstituteMode(mode.id, {
        ...mode,
        readIdentity: identity,
        delaySeconds: 0,
      });
      await handlers.onMessage(message("11", "10"));
      await vi.waitFor(
        () =>
          expect(
            channel.listSubstituteTasks(mode.id).filter((task) => task.status !== "skipped"),
          ).toEqual([
            expect.objectContaining({
              identityDelivery: expect.objectContaining({ status: "review" }),
            }),
          ]),
        { timeout: 15000 },
      );
      const task = channel
        .listSubstituteTasks(mode.id)
        .find((candidate) => candidate.status !== "skipped")!;
      expect(host.daemon.agentManager.getAgent(task.agentId!)?.background).toBe(false);
      expect(task.configurationSnapshot?.id).toBe(mode.id);
      expect(send).not.toHaveBeenCalled();
      await channel.updateSubstituteMode(mode.id, {
        ...mode,
        readIdentity: identity,
        listenChats: ["20"],
        replyMode: "thread",
        customPrompt: "new prompt",
      });
      const results = await Promise.all([
        client.manageLarkUserIdentity({
          op: "task_review",
          kind: "substitute",
          taskId: task.id,
          decision: "send",
          body: "reviewed",
        }),
        channel.manageTaskIdentity("two", {
          op: "task_review",
          kind: "substitute",
          taskId: task.id,
          decision: "send",
          body: "reviewed",
        }),
      ]);
      expect(results.map((r) => r.error)).toEqual([null, null]);
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0]![0]).toMatchObject({
        chatId: "10",
        text: "@2 【机器人代答】\n\nreviewed",
      });
      await channel.updateSubstituteMode(mode.id, { ...mode, readIdentity: identity });
      await handlers.onMessage(message("12", "10"));
      await vi.waitFor(
        () =>
          expect(
            channel.listSubstituteTasks(mode.id).find((t) => t.messageId === "12"),
          ).toMatchObject({
            status: "skipped",
            error: "机器人、用户对话已达到最大轮次",
            agentId: null,
          }),
        { timeout: 15000 },
      );
      expect(send).toHaveBeenCalledTimes(1);
      const cardMode = await channel.createSubstituteMode(
        LarkSubstituteModeCreateInputSchema.parse({
          name: "Final cards",
          botId: "",
          readIdentity: identity,
          enabled: true,
          sendMode: "review",
          delaySeconds: 15,
          disclosure: {},
          target,
          allowlist: [{ id: "all", type: "all" }],
          listenChats: ["50"],
          triggerPrefix: "请代答",
          messageContext: {
            privatePreviousMessageCount: 0,
            groupPreviousMessageCount: 0,
            groupFollowingMessageCount: 0,
          },
        }),
      );
      const card = {
        ...message("51", "50", 2),
        type: 14,
        atUserIds: ["1"],
        atMe: true,
        content: "请代答 ...",
        raw: { type: 14, cardStreaming: true },
      };
      await handlers.onMessage(card);
      expect(channel.listSubstituteTasks(cardMode.id)).toHaveLength(0);
      await handlers.onMessage({
        ...card,
        atUserIds: [],
        atMe: false,
        raw: { type: 14, cardStreaming: false },
        content: "请代答 final without owner mention",
      });
      expect(channel.listSubstituteTasks(cardMode.id)).toHaveLength(0);
      await handlers.onMessage({
        ...card,
        raw: { type: 14, cardStreaming: false },
        content: "请代答 first final",
      });
      const firstCardTask = channel.listSubstituteTasks(cardMode.id)[0]!;
      expect(firstCardTask.status).toBe("pending");
      const finalCard = {
        ...card,
        raw: { type: 14, cardStreaming: false },
        content: "请代答 updated final question",
      };
      await handlers.onMessage(finalCard);
      expect(channel.listSubstituteTasks(cardMode.id)).toEqual([
        expect.objectContaining({
          id: firstCardTask.id,
          content: finalCard.content,
          status: "pending",
        }),
      ]);
      await handlers.onMessage(finalCard);
      await vi.waitFor(
        () =>
          expect(channel.listSubstituteTasks(cardMode.id)[0]?.identityDelivery?.status).toBe(
            "review",
          ),
        { timeout: 30000 },
      );
      const finalCardTask = channel.listSubstituteTasks(cardMode.id)[0]!;
      expect(finalCardTask.rawMessage?.paseoSourceRevision).toBe(1);
      await handlers.onMessage({ ...finalCard, content: "请代答 later change after review" });
      expect(channel.listSubstituteTasks(cardMode.id)[0]?.content).toBe(finalCard.content);
      expect(
        (
          await client.manageLarkUserIdentity({
            op: "task_review",
            kind: "substitute",
            taskId: finalCardTask.id,
            decision: "send",
            body: "final card answer",
          })
        ).error,
      ).toBeNull();
      expect(send).toHaveBeenCalledTimes(2);
      await handlers.onMessage(finalCard);
      expect(send).toHaveBeenCalledTimes(2);
      const processor = await channel.createGroupMessageProcessor(
        LarkGroupMessageProcessorCreateInputSchema.parse({
          name: "Shared group",
          botId: "",
          readIdentity: identity,
          enabled: true,
          sendMode: "review",
          maxBotDialogueRounds: 1,
          target,
          listenChats: ["30"],
          realtime: { enabled: true, delaySeconds: 0 },
          context: { previousMessageCount: 0, followingMessageCount: 0 },
          replyPrompt: "answer",
        }),
      );
      await handlers.onMessage(message("31", "30", 2));
      await vi.waitFor(
        () =>
          expect(channel.listGroupMessageProcessorTasks(processor.id)).toEqual([
            expect.objectContaining({
              identityDelivery: expect.objectContaining({ status: "review" }),
            }),
          ]),
        { timeout: 15000 },
      );
      const groupTask = channel.listGroupMessageProcessorTasks(processor.id)[0]!;
      expect(host.daemon.agentManager.getAgent(groupTask.agentId!)?.background).toBe(false);
      expect(
        (
          await channel.manageTaskIdentity("discard", {
            op: "task_review",
            kind: "group",
            taskId: groupTask.id,
            decision: "discard",
          })
        ).error,
      ).toBeNull();
      await handlers.onMessage({ ...message("32", "30", 2), rootId: "31" });
      await vi.waitFor(
        () =>
          expect(
            channel.listGroupMessageProcessorTasks(processor.id).find((t) => t.messageId === "32"),
          ).toMatchObject({
            status: "skipped",
            error: "机器人、用户对话已达到最大轮次",
            agentId: null,
          }),
        { timeout: 15000 },
      );
      const bash = await channel.createGroupMessageProcessor(
        LarkGroupMessageProcessorCreateInputSchema.parse({
          name: "Shared bash",
          botId: "",
          readIdentity: identity,
          enabled: true,
          target,
          listenChats: ["40"],
          processingType: "bash",
          bashScript: "printf shared-bash-output",
          replyPrompt: "",
          realtime: { enabled: true, delaySeconds: 0 },
          context: { previousMessageCount: 0, followingMessageCount: 0 },
        }),
      );
      await handlers.onMessage(message("41", "40", 2));
      await vi.waitFor(
        () => expect(channel.listGroupMessageProcessorTasks(bash.id)[0]?.status).toBe("completed"),
        { timeout: 15000 },
      );
      expect(channel.listGroupMessageProcessorTasks(bash.id)[0]?.bashResult?.stdout).toBe(
        "shared-bash-output",
      );
      expect(send).toHaveBeenCalledTimes(2);
      expect(channel.userIdentity.store.tasks()).toEqual([]);
      await host.daemon.agentManager.flush();
      const agent = await host.daemon.agentStorage.get(task.agentId!);
      expect(agent?.labels["lark.substituteTaskId"]).toBe(task.id);
      expect(agent?.title).toBe("请代答 question from whitelist");
      const workspaces = JSON.parse(
        await readFile(path.join(root, ".paseo", "projects", "workspaces.json"), "utf8"),
      ) as Array<{ workspaceId: string; title: string | null }>;
      expect(workspaces.find((entry) => entry.workspaceId === agent?.workspaceId)?.title).toBe(
        "请代答 question from whitelist",
      );
      for (const [filename, messageId] of [
        ["lark-substitute-tasks.json", "12"],
        ["lark-group-processor-tasks.json", "32"],
      ]) {
        const stored = JSON.parse(
          await readFile(path.join(root, ".paseo", "channels", filename), "utf8"),
        );
        expect(
          stored.tasks.find((entry: { messageId: string }) => entry.messageId === messageId),
        ).toMatchObject({
          status: "skipped",
          error: "机器人、用户对话已达到最大轮次",
          agentId: null,
        });
      }
      const db = new DatabaseSync(path.join(root, ".paseo", "paseo.db"), { readOnly: true });
      try {
        const rows = db
          .prepare(
            "SELECT count(*) AS n FROM timeline_rows r JOIN timeline_scopes s ON s.id = r.scope_id WHERE s.agent_id = ?",
          )
          .get(task.agentId) as { n: number };
        expect(rows.n).toBeGreaterThan(0);
      } finally {
        db.close();
      }
    } finally {
      await client?.close();
      await host?.close();
      vi.restoreAllMocks();
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
  60000,
);
