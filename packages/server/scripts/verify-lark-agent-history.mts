import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { LarkChannelService } from "../src/server/channels/lark/lark-channel-service.js";
import { LarkInvocationContextStore } from "../src/server/channels/lark/lark-invocation-context.js";
import { LarkUserStore } from "../src/server/channels/lark/user-session/store.js";
import { personalTaskHistoryBinding } from "../src/server/channels/lark/lark-personal-task-history.js";
import { issueAgentLocalIdentityCredential } from "../src/server/agent/agent-local-identity.js";
import { runLocalLarkHistory } from "../src/server/channels/lark/lark-history-command.js";
import type { LarkProtocolClientLike } from "../src/server/channels/lark/user-session/protocol/client.js";
import { LarkSubstituteModeSchema } from "@getpaseo/protocol/messages";
import { personalTaskEvent } from "../src/server/channels/lark/lark-task-identity-adapter.js";
import { LarkHistoryAuthorizationError } from "../src/server/channels/lark/lark-invocation-history.js";

for (const failure of [
  null,
  new LarkHistoryAuthorizationError("history_user_access_denied"),
  Object.assign(new Error("HTTP 401"), { code: "LARK_GATEWAY_HTTP" }),
  Object.assign(new Error("HTTP 403"), { code: "LARK_GATEWAY_HTTP" }),
])
  test(`native personal substitute pre-read ${failure ? failure.message : "transport failure permits Agent start"}`, async () => {
    const denied = Boolean(failure);
    const h = await harness("substitute");
    try {
      const mode = LarkSubstituteModeSchema.parse({
        id: "mode",
        name: "oncall",
        botId: "",
        enabled: true,
        readIdentity: h.task.identity.read,
        disclosure: {},
        target: { kind: "workspace", provider: "claude", cwd: h.home, workspaceId: null },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      const matched = {
        mode,
        substituteUser: { openId: "42", name: "Owner" },
        groupContext: { chatId: "group", name: "Group" },
        groupAllowRules: [],
        groupDenyRules: [],
        messageAllowRules: [],
        messageDenyRules: [],
      };
      let started = false,
        prompt = "";
      const stop = new Error("agent-start-sentinel");
      const service = Object.assign(Object.create(LarkChannelService.prototype), {
        paseoHome: h.home,
        logger: { warn() {} },
        taskHistory: async () => {
          throw failure ?? new Error("transport timeout");
        },
        requireTaskIdentity() {},
        substituteTaskStore: { isCurrentSource: () => true, markRunning: async () => h.task },
        createPersonalTaskInvocation: async () => ({ invocationId: "bound" }),
        invocationContexts: { appendPrompt: (text: string) => text + "\n--invocation bound" },
        resolveTarget: (_config: unknown, _event: unknown, text: string) => {
          prompt = text;
          return { provider: "claude", cwd: h.home, labels: {} };
        },
        botLoopGuard: { claimBotReply: () => ({ allowed: true }) },
        dialogueReplyIdentity: () => "answer-bot",
        nativeTaskAgentConfig: () => ({}),
        createAgent: async () => {
          started = true;
          throw stop;
        },
      });
      const event = personalTaskEvent(h.source);
      await assert.rejects(
        service.dispatchNativeIdentitySubstitute(h.task, event, mode, matched, {
          id: "",
          config: {},
        }),
        { message: failure?.message ?? stop.message },
      );
      assert.equal(started, !denied);
      if (!denied) {
        assert.match(prompt, /history_preload_unavailable/u);
        assert.match(prompt, /--invocation bound/u);
      }
    } finally {
      await rm(h.home, { recursive: true, force: true });
    }
  });

async function harness(kind: "substitute" | "group_processor") {
  const home = await mkdtemp(path.join(tmpdir(), "history-authority-"));
  const users = new LarkUserStore(home);
  await users.initialize();
  const account = await users.connect({
    account: { userId: "42", name: "Owner" },
    credentials: {
      userId: "42",
      region: "feishu",
      cookies: { session: "test" },
      deviceId: "device",
      appKey: "key",
      csrfToken: "csrf",
      webAppId: "1",
      savedAt: 1,
    },
  });
  const task = {
    id: "task",
    modeId: "mode",
    processorId: "mode",
    agentId: "agent",
    status: "running",
    chatId: "group",
    messageId: "other-person-source",
    rawMessage: {},
    identity: {
      read: { type: "user" as const, accountId: account.id },
      reply: { type: "bot" as const, botId: "answer-bot" },
      configUpdatedAt: "revision",
      readAccountVersion: account.version,
      readUserId: account.userId,
      readRegion: account.region,
    },
  };
  const config = { id: "mode", enabled: true, updatedAt: "revision" };
  const tasksFile = path.join(
    home,
    "channels",
    kind === "substitute" ? "lark-substitute-tasks.json" : "lark-group-processor-tasks.json",
  );
  const configFile = path.join(
    home,
    "channels",
    kind === "substitute" ? "lark-substitute-modes.json" : "lark-group-processors.json",
  );
  await mkdir(path.dirname(tasksFile), { recursive: true });
  const saveTask = () => writeFile(tasksFile, JSON.stringify({ tasks: [task] }));
  const saveConfig = () =>
    writeFile(
      configFile,
      JSON.stringify({ [kind === "substitute" ? "modes" : "processors"]: [config] }),
    );
  await saveTask();
  await saveConfig();
  const contexts = await LarkInvocationContextStore.open(home);
  const context = await contexts.create({
    personalTask: personalTaskHistoryBinding(kind, task),
    receivingBotId: "",
    receivingAppId: "",
    historyBotId: "",
    historyAppId: "",
    userId: "other-person",
    chatId: "group",
    threadId: "other-person-source",
    rootMessageId: null,
    parentMessageId: null,
    messageId: task.messageId,
    quotedMessageId: null,
    beforeTime: 1000,
  });
  await contexts.bind(context, "agent", home);
  const agentIdentityCredential = await issueAgentLocalIdentityCredential(home, "agent");
  const query = {
    paseoHome: home,
    invocationId: context.invocationId,
    agentId: "agent",
    agentIdentityCredential,
    operation: "index" as const,
  };
  const source = {
    messageId: task.messageId,
    chatId: "group",
    fromId: "other-person",
    chatType: 2,
    type: 4,
    threadId: task.messageId,
    rootId: "",
    parentId: "",
    createTime: 1000,
    position: 1,
    raw: {},
    content: "source",
    atMe: false,
    atUserIds: [],
    cid: "",
  };
  const reply = {
    ...source,
    messageId: "later-reply",
    threadId: "another-topic",
    rootId: "another-root",
    createTime: 2000,
    position: 0,
  };
  let closed = 0;
  const client = {
    messagesByIds: async () => [source],
    lookup: async () => ({
      chats: new Map([["group", { id: "group", type: 2, chatMode: 0 }]]),
      chatters: new Map(),
    }),
    groupHistoryPage: async () => ({ messages: [reply], nextToken: null }),
    stop: async () => {
      closed++;
    },
  } as unknown as LarkProtocolClientLike;
  return {
    home,
    task,
    config,
    tasksFile,
    configFile,
    saveTask,
    saveConfig,
    query,
    source,
    client,
    closed: () => closed,
  };
}

for (const kind of ["substitute", "group_processor"] as const) {
  for (const denied of [false, true])
    test(`personal ${kind} source hydration ${denied ? "denial blocks group query" : "timeout still permits group query"}`, async () => {
      const h = await harness(kind);
      try {
        h.client.messagesByIds = async () => {
          throw denied
            ? Object.assign(new Error("HTTP 403"), { code: "LARK_GATEWAY_HTTP" })
            : new Error("source hydration timeout");
        };
        const promise = runLocalLarkHistory(
          { ...h.query, operation: "group" },
          () => {
            throw new Error("must not use bot");
          },
          () => h.client,
        );
        if (denied) await assert.rejects(promise);
        else
          assert.deepEqual(
            (await promise).index?.messages.map((m) => m.messageId),
            ["later-reply"],
          );
        assert.equal(h.closed(), 1);
      } finally {
        await rm(h.home, { recursive: true, force: true });
      }
    });
  test(`personal ${kind} history command reads later cross-topic replies without changing durable state`, async () => {
    const h = await harness(kind);
    try {
      const files = [
        h.tasksFile,
        h.configFile,
        path.join(h.home, "channels", "lark-user-session.json"),
      ];
      // Account path comes from the store; compare actual persistence instead of assuming its name.
      files[2] = new LarkUserStore(h.home).filePath;
      const before = await Promise.all(files.map((file) => readFile(file, "utf8")));
      const result = await runLocalLarkHistory(
        h.query,
        () => {
          throw new Error("must not use bot");
        },
        () => h.client,
      );
      assert.equal(result.index?.selection?.scope, "group");
      assert.deepEqual(
        result.index?.messages.map((m) => m.messageId),
        ["later-reply"],
      );
      assert.equal(result.context.messageId, "other-person-source");
      assert.deepEqual(await Promise.all(files.map((file) => readFile(file, "utf8"))), before);
      assert.equal(h.closed(), 1);
    } finally {
      await rm(h.home, { recursive: true, force: true });
    }
  });
  for (const change of ["cancel", "config", "source-chat", "source-revision"] as const)
    test(`personal ${kind} history rejects ${change} during network read`, async () => {
      const h = await harness(kind);
      try {
        if (change === "source-chat") h.source.chatId = "foreign";
        h.client.groupHistoryPage = async () => {
          if (change === "cancel") {
            h.task.status = "cancelled";
            await h.saveTask();
          }
          if (change === "config") {
            h.config.updatedAt = "changed";
            await h.saveConfig();
          }
          if (change === "source-revision") {
            h.task.rawMessage = { changed: true };
            await h.saveTask();
          }
          return { messages: [], nextToken: null };
        };
        await assert.rejects(
          runLocalLarkHistory(
            h.query,
            () => {
              throw new Error("must not use bot");
            },
            () => h.client,
          ),
        );
        assert.equal(h.closed(), 1);
      } finally {
        await rm(h.home, { recursive: true, force: true });
      }
    });
}

for (const kind of ["substitute", "group_processor"] as const)
  test(`personal ${kind} creates and binds history invocation`, async () => {
    const home = await mkdtemp(path.join(tmpdir(), "agent-history-"));
    try {
      const contexts = await LarkInvocationContextStore.open(home);
      const service = Object.assign(Object.create(LarkChannelService.prototype), {
        invocationContexts: contexts,
      });
      const task = {
        id: "task",
        modeId: "mode",
        processorId: "mode",
        agentId: "agent",
        chatId: "group",
        messageId: "message-from-other",
        rawMessage: {},
        identity: {
          read: { type: "user", accountId: "account" },
          reply: { type: "bot", botId: "answer-bot" },
          readAccountVersion: 1,
          readUserId: "owner",
          readRegion: "feishu",
          configUpdatedAt: "revision",
        },
      };
      const event = {
        messageId: task.messageId,
        chatId: task.chatId,
        openId: "other-user",
        threadId: "topic",
        rootMessageId: "root",
        createTime: 1000,
      };
      const context =
        kind === "group_processor"
          ? await service.createGroupTaskInvocation(
              task,
              { id: "mode", botId: "" },
              { id: "", config: {} },
              event,
            )
          : await service.createPersonalTaskInvocation("substitute", task, event);
      assert.ok(context);
      assert.equal(context.personalTask.kind, kind);
      assert.equal(context.personalTask.accountId, "account");
      assert.equal(context.receivingBotId, "");
      const bound = await contexts.bind(context, "agent", home);
      assert.equal(bound.agentId, "agent");
      const prompt = contexts.appendPrompt("question", bound);
      assert.match(prompt, /history group/u);
      assert.equal(bound.messageId, "message-from-other");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
