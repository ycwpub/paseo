import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import {
  LarkSubstituteModeSchema,
  type LarkSubstituteMode,
  type LarkSubstituteTask,
} from "@getpaseo/protocol/messages";
import type { LarkTaskIdentitySnapshot } from "@getpaseo/protocol/channel/lark/task-identity";
import { LarkChannelService } from "./lark-channel-service.js";
import { LarkSubstituteTaskStore } from "./lark-substitute-task-store.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";

interface Harness {
  admitIdentitySubstitute(
    mode: LarkSubstituteMode,
    event: NormalizedLarkMessageEvent,
    source: "listener" | "scan",
    beforeEnqueue?: () => Promise<boolean>,
  ): Promise<boolean>;
  executeIdentitySubstitute(
    task: LarkSubstituteTask,
    event: NormalizedLarkMessageEvent,
  ): Promise<void>;
}

async function fixture(kind: "user" | "bot", authorized = true) {
  const home = await mkdtemp(path.join(os.tmpdir(), "lark-substitute-scope-"));
  const now = new Date().toISOString();
  const read =
    kind === "user"
      ? { type: "user" as const, accountId: "account" }
      : { type: "bot" as const, botId: "bot" };
  const owner = kind === "user" ? "100" : "ou_owner";
  const mode = LarkSubstituteModeSchema.parse({
    id: "mode",
    name: "mode",
    enabled: true,
    botId: kind === "bot" ? "bot" : "",
    readIdentity: read,
    replyIdentity: read,
    taskListScope: "group_whitelist",
    audienceAllowRuleGroups: [
      {
        id: "all",
        conversationRules: [{ id: "all", type: "all" }],
        userRules: [{ id: "senders", type: "all" }],
      },
    ],
    disclosure: {},
    target: { kind: "workspace", provider: "claude", cwd: home, workspaceId: null },
    createdAt: now,
    updatedAt: now,
  });
  const identity: LarkTaskIdentitySnapshot = { read, reply: read, configUpdatedAt: now };
  const tasks = await LarkSubstituteTaskStore.open(home);
  const directory = vi.fn().mockResolvedValue(null);
  const schedule = vi.fn();
  const dispatch = vi.fn();
  const service: Harness = Object.assign(Object.create(LarkChannelService.prototype), {
    substituteTaskStore: tasks,
    substituteModeStore: { get: () => mode },
    captureTaskIdentity: () => identity,
    requireTaskIdentity: vi.fn(),
    userIdentity: {
      runtime: {
        requireConnection: () => ({ account: { userId: owner, name: "本人", email: null } }),
      },
    },
    identityReadBot: () => ({ id: "bot", config: { appId: kind === "bot" ? "cli_app" : null } }),
    userOAuthService: {
      getStatus: () =>
        authorized ? { authorized: true, openId: owner, displayName: "本人", email: null } : null,
    },
    taskIdentityDirectory: directory,
    scheduleIdentitySubstitute: schedule,
    taskReplyFingerprint: () => "fingerprint",
    usesBotSubstituteTransport: () => false,
    dispatchNativeIdentitySubstitute: dispatch,
    completeSubstituteTask: (id: string, status: "skipped") => tasks.markCompleted(id, status, now),
  });
  const event: NormalizedLarkMessageEvent = {
    eventId: "event",
    messageId: "message",
    chatId: kind === "user" ? "200" : "oc_chat",
    chatType: "group",
    openId: kind === "user" ? "101" : "ou_sender",
    unionId: null,
    displayName: "对方",
    topicName: null,
    text: "@本人 请帮忙",
    mentions: [],
    threadId: null,
    rootMessageId: null,
    createTime: Date.now(),
  };
  const mention = (id: string) => ({
    key: id,
    name: id,
    openId: id,
    userId: null,
    appId: null,
    idType: "open_id",
  });
  return {
    home,
    owner,
    mode,
    identity,
    tasks,
    directory,
    schedule,
    dispatch,
    service,
    event,
    mention,
  };
}

it.each(["user", "bot"] as const)(
  "%s ignores unrelated group messages on live and scan paths without creating tasks",
  async (kind) => {
    const f = await fixture(kind);
    try {
      for (const source of ["listener", "scan"] as const) {
        for (const mentions of [[], [f.mention("bot")], [f.mention("other")], [f.mention("all")]]) {
          expect(
            await f.service.admitIdentitySubstitute(f.mode, { ...f.event, mentions }, source),
          ).toBe(false);
        }
      }
      expect(f.tasks.list()).toEqual([]);
      expect(f.directory).not.toHaveBeenCalled();
      expect(f.schedule).not.toHaveBeenCalled();
    } finally {
      await rm(f.home, { recursive: true, force: true });
    }
  },
);

it.each(["user", "bot"] as const)(
  "%s admits all private sender types and only owner-mentioned groups, with durable deduplication",
  async (kind) => {
    const f = await fixture(kind);
    try {
      for (const source of ["listener", "scan"] as const) {
        for (const senderType of ["user", "app", "bot"]) {
          const event = {
            ...f.event,
            chatType: "p2p",
            senderType,
            messageId: `${source}-${senderType}`,
            chatId:
              kind === "user"
                ? String(200 + f.schedule.mock.calls.length)
                : `oc_${source}_${senderType}`,
          };
          expect(await f.service.admitIdentitySubstitute(f.mode, event, source)).toBe(true);
          expect(await f.service.admitIdentitySubstitute(f.mode, event, source)).toBe(true);
        }
        expect(
          await f.service.admitIdentitySubstitute(
            f.mode,
            { ...f.event, messageId: source, mentions: [f.mention(f.owner)] },
            source,
          ),
        ).toBe(true);
      }
      expect(f.tasks.list()).toHaveLength(8);
      expect(f.schedule).toHaveBeenCalledTimes(8);
      expect((await LarkSubstituteTaskStore.open(f.home)).list()).toHaveLength(8);
    } finally {
      await rm(f.home, { recursive: true, force: true });
    }
  },
);

it("checks private replies after matching and before creating or scheduling any task", async () => {
  const f = await fixture("user");
  try {
    const beforeEnqueue = vi.fn().mockResolvedValue(false);
    expect(
      await f.service.admitIdentitySubstitute(
        f.mode,
        { ...f.event, chatType: "p2p" },
        "scan",
        beforeEnqueue,
      ),
    ).toBe(false);
    expect(beforeEnqueue).toHaveBeenCalledTimes(1);
    expect(f.tasks.list()).toEqual([]);
    expect(f.schedule).not.toHaveBeenCalled();
    beforeEnqueue.mockClear();
    expect(await f.service.admitIdentitySubstitute(f.mode, f.event, "scan", beforeEnqueue)).toBe(
      false,
    );
    expect(beforeEnqueue).not.toHaveBeenCalled();
  } finally {
    await rm(f.home, { recursive: true, force: true });
  }
});
it("does not retain rejected private messages already replied to in expanded task scope", async () => {
  const f = await fixture("user");
  try {
    const restricted = {
      ...f.mode,
      audienceDenyRuleGroups: [
        {
          id: "deny",
          conversationRules: [{ id: "all", type: "all" as const }],
          userRules: [{ id: "all", type: "all" as const }],
        },
      ],
    };
    const beforeEnqueue = vi.fn().mockResolvedValue(false);
    expect(
      await f.service.admitIdentitySubstitute(
        restricted,
        { ...f.event, chatType: "p2p" },
        "scan",
        beforeEnqueue,
      ),
    ).toBe(false);
    expect(f.tasks.list()).toEqual([]);
    expect(f.schedule).not.toHaveBeenCalled();
    expect(beforeEnqueue).toHaveBeenCalledTimes(1);
  } finally {
    await rm(f.home, { recursive: true, force: true });
  }
});

it("does not substitute a bot ID for a missing OAuth user", async () => {
  const f = await fixture("bot", false);
  try {
    expect(
      await f.service.admitIdentitySubstitute(
        f.mode,
        { ...f.event, mentions: [f.mention("bot")] },
        "listener",
      ),
    ).toBe(false);
    expect(f.tasks.list()).toEqual([]);
  } finally {
    await rm(f.home, { recursive: true, force: true });
  }
});

it.each(["user", "bot"] as const)(
  "%s retry matches the owner and skips unmentioned group messages",
  async (kind) => {
    const f = await fixture(kind);
    try {
      for (const addressed of [false, true]) {
        const event = {
          ...f.event,
          messageId: String(addressed),
          mentions: addressed ? [f.mention(f.owner)] : [],
        };
        const task = await f.tasks.enqueue(
          {
            modeId: f.mode.id,
            modeName: f.mode.name,
            botId: f.mode.botId,
            source: "group_listener",
            chatId: event.chatId,
            chatName: null,
            messageId: event.messageId,
            senderOpenId: event.openId,
            senderName: null,
            content: event.text,
            scheduledAt: null,
            identity: f.identity,
            configurationSnapshot: f.mode,
          },
          f.mode.createdAt,
        );
        await f.service.executeIdentitySubstitute(task, event);
        if (!addressed) expect(f.tasks.get(task.id)?.status).toBe("skipped");
      }
      expect(f.dispatch).toHaveBeenCalledTimes(1);
      expect(f.dispatch.mock.calls[0]![3].substituteUser.openId).toBe(f.owner);
    } finally {
      await rm(f.home, { recursive: true, force: true });
    }
  },
);
