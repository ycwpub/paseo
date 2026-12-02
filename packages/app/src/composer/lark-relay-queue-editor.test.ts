import { expect, test } from "vitest";
import type { LarkRelayQueueAction } from "@getpaseo/protocol/channel/lark/queue-rpc-schemas";
import {
  LarkRelayQueueEditor,
  type LarkRelayQueueEditorPorts,
  type LarkRelayQueueMutationResult,
} from "./lark-relay-queue-editor";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function harness() {
  let draft = {
    text: "previous draft",
    attachments: ["image", "workspace"],
    resources: ["mcp", "skill"],
  };
  const calls: Array<{ agentId: string; action: LarkRelayQueueAction }> = [];
  const lease = deferred<LarkRelayQueueMutationResult>();
  const ports: LarkRelayQueueEditorPorts<typeof draft> = {
    mutate: async (request) => {
      calls.push(request);
      return request.action.type === "edit" ? lease.promise : { error: null };
    },
    readDraft: () => draft,
    showEdit: (text) => {
      draft = { text, attachments: [], resources: [] };
    },
    restoreDraft: (value) => {
      draft = value;
    },
    publishStatus: () => {},
    scheduleRenewal: () => () => {},
    failureMessage: () => "Queue action failed",
  };
  const editor = new LarkRelayQueueEditor("agent", ports);
  return { editor, ports, calls, lease, draft: () => draft };
}

test("reserves a daemon lease before replacing the draft and saves with complete identity", async () => {
  const h = harness();
  const begin = h.editor.begin({ botId: "bot", messageId: "om_b", text: "queued B" });
  expect(h.draft()).toEqual({
    text: "previous draft",
    attachments: ["image", "workspace"],
    resources: ["mcp", "skill"],
  });
  expect(h.editor.blocksSubmit()).toBe(true);
  h.lease.resolve({ editToken: "lease", expiresAt: "2026-12-02T10:00:00Z", error: null });
  await begin;
  expect(h.draft()).toEqual({ text: "queued B", attachments: [], resources: [] });
  expect(await h.editor.submit("updated B")).toBe(true);
  expect(h.calls).toEqual([
    { agentId: "agent", action: { type: "edit", botId: "bot", messageId: "om_b" } },
    {
      agentId: "agent",
      action: { type: "save", botId: "bot", messageId: "om_b", token: "lease", text: "updated B" },
    },
  ]);
  expect(h.draft()).toEqual({
    text: "previous draft",
    attachments: ["image", "workspace"],
    resources: ["mcp", "skill"],
  });
  expect(h.editor.blocksSubmit()).toBe(false);
});

test("failed save or cancel retains edited input and intercepts ordinary submission until cancellation succeeds", async () => {
  const h = harness();
  h.lease.resolve({ editToken: "lease", expiresAt: "2026-12-02T10:00:00Z", error: null });
  await h.editor.begin({ botId: "bot", messageId: "om_b", text: "queued B" });
  h.ports.mutate = async (request) => {
    h.calls.push(request);
    return { error: "Host disconnected" };
  };
  expect(await h.editor.submit("unsaved B")).toBe(true);
  expect(h.editor.getSnapshot().error).toBe("Host disconnected");
  expect(h.editor.blocksSubmit()).toBe(true);
  await h.editor.cancel();
  expect(h.draft().text).toBe("queued B");
  expect(h.editor.blocksSubmit()).toBe(true);
  h.ports.mutate = async (request) => {
    h.calls.push(request);
    return { error: null };
  };
  await h.editor.cancel();
  expect(h.calls.at(-1)).toEqual({
    agentId: "agent",
    action: { type: "cancel", botId: "bot", messageId: "om_b", token: "lease" },
  });
  expect(h.draft().text).toBe("previous draft");
  expect(h.editor.blocksSubmit()).toBe(false);
});

test("renews the edit lease and restores the draft on disposal without stale save responses", async () => {
  const h = harness();
  let renew: (() => void) | null = null;
  const scheduled: string[] = [];
  h.ports.scheduleRenewal = (expiry, callback) => {
    scheduled.push(expiry);
    renew = callback;
    return () => {
      renew = null;
    };
  };
  h.lease.resolve({ editToken: "lease", expiresAt: "2026-12-02T10:00:00Z", error: null });
  await h.editor.begin({ botId: "bot", messageId: "om_b", text: "queued B" });
  expect(scheduled).toEqual(["2026-12-02T10:00:00Z"]);
  h.ports.mutate = async (request) => {
    h.calls.push(request);
    return { error: null, expiresAt: "2026-12-02T10:01:00Z" };
  };
  await h.editor.renew();
  expect(h.calls.at(-1)).toEqual({
    agentId: "agent",
    action: { type: "renew", botId: "bot", messageId: "om_b", token: "lease" },
  });
  expect(scheduled.at(-1)).toBe("2026-12-02T10:01:00Z");
  const saved = deferred<{ error: null }>();
  h.ports.mutate = async (request) => {
    h.calls.push(request);
    return request.action.type === "save" ? saved.promise : { error: null };
  };
  const saving = h.editor.submit("late save");
  h.editor.dispose();
  expect(h.draft().text).toBe("previous draft");
  expect(renew).toBeNull();
  const restored = h.draft();
  saved.resolve({ error: null });
  await saving;
  expect(h.draft()).toBe(restored);
  expect(h.calls.at(-1)?.action.type).toBe("cancel");
});

test("releases a late reservation after navigation without touching the new draft", async () => {
  const h = harness();
  const beginning = h.editor.begin({ botId: "bot", messageId: "om_b", text: "queued B" });
  h.editor.dispose();
  h.lease.resolve({ editToken: "late", expiresAt: "2026-12-02T10:00:00Z", error: null });
  await beginning;
  expect(h.draft().text).toBe("previous draft");
  expect(h.calls.at(-1)).toEqual({
    agentId: "agent",
    action: { type: "cancel", botId: "bot", messageId: "om_b", token: "late" },
  });
});

test("serializes remove, steer and complete multi-bot reorder actions and exposes errors", async () => {
  const h = harness();
  const pending = deferred<{ error: null }>();
  h.ports.mutate = async (request) => {
    h.calls.push(request);
    return pending.promise;
  };
  const removing = h.editor.perform({ type: "remove", botId: "bot-a", messageId: "om_same" });
  await h.editor.perform({ type: "steer", botId: "bot-b", messageId: "om_same" });
  expect(h.calls).toEqual([
    { agentId: "agent", action: { type: "remove", botId: "bot-a", messageId: "om_same" } },
  ]);
  pending.resolve({ error: null });
  await removing;
  h.ports.mutate = async (request) => {
    h.calls.push(request);
    return { error: null };
  };
  await h.editor.perform({ type: "steer", botId: "bot-b", messageId: "om_same" });
  await h.editor.perform({
    type: "reorder",
    order: [
      { botId: "bot-b", messageId: "om_same" },
      { botId: "bot-a", messageId: "om_next" },
    ],
  });
  expect(h.calls.slice(1)).toEqual([
    { agentId: "agent", action: { type: "steer", botId: "bot-b", messageId: "om_same" } },
    {
      agentId: "agent",
      action: {
        type: "reorder",
        order: [
          { botId: "bot-b", messageId: "om_same" },
          { botId: "bot-a", messageId: "om_next" },
        ],
      },
    },
  ]);
  h.ports.mutate = async () => ({ error: "Queue changed; retry" });
  await h.editor.perform({ type: "remove", botId: "bot-a", messageId: "om_next" });
  expect(h.editor.getSnapshot()).toEqual({
    pending: false,
    editing: null,
    error: "Queue changed; retry",
  });
  expect(h.draft().text).toBe("previous draft");
});

test("uses authoritative text from the reservation snapshot", async () => {
  const h = harness();
  h.lease.resolve({
    editToken: "lease",
    expiresAt: "2026-12-02T10:00:00Z",
    error: null,
    status: {
      enabled: true,
      connectionStatus: "connected",
      error: null,
      appId: null,
      hasAppSecret: true,
      hasEncryptKey: false,
      hasVerificationToken: false,
      domain: "feishu",
      target: { kind: "workspace", cwd: null, workspaceId: null },
      substitute: { enabled: false, openId: null, name: null },
      bot: null,
      pendingPairings: [],
      authorizedUsers: [],
      activeBotId: null,
      bots: [],
      queuedMessages: [
        {
          agentId: "agent",
          botId: "bot",
          messageId: "om_b",
          text: "authoritative B",
          createdAt: "2026-12-02T10:00:00Z",
          editing: true,
        },
      ],
    },
  });
  await h.editor.begin({ botId: "bot", messageId: "om_b", text: "stale B" });
  expect(h.draft().text).toBe("authoritative B");
});

test.each(["Message is not queued for this Agent", "Invalid or expired edit lease"])(
  "cancel restores the draft when the daemon confirms the reservation is gone: %s",
  async (error) => {
    const h = harness();
    h.lease.resolve({ editToken: "lease", expiresAt: "2026-12-02T10:00:00Z", error: null });
    await h.editor.begin({ botId: "bot", messageId: "om_b", text: "queued B" });
    h.ports.mutate = async () => ({ error });
    await h.editor.submit("unsaved B");
    expect(h.editor.blocksSubmit()).toBe(true);
    await h.editor.cancel();
    expect(h.draft().text).toBe("previous draft");
    expect(h.editor.blocksSubmit()).toBe(false);
  },
);
