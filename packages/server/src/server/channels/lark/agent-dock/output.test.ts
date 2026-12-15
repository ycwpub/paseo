import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LarkCapabilityLedger } from "./ledger.js";
import {
  classifyTurnSource,
  shouldSyncTurn,
  LarkTurnSync,
  boundTrace,
  LarkOutputCards,
  LarkOutputSpecSchema,
  renderOutputCard,
  withLarkSourceBadge,
} from "./output.js";
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
async function ledger() {
  const dir = await mkdtemp(path.join(tmpdir(), "paseo-lark-output-"));
  dirs.push(dir);
  return LarkCapabilityLedger.open(path.join(dir, "ledger.json"));
}
const binding = { botId: "b", appId: "app", chatId: "c", agentId: "a", replyMessageId: "root" };
describe("native Lark non-channel output", () => {
  it("uses schema-2 markdown badges and escapes arbitrary origin tags", () => {
    const card = withLarkSourceBadge(
      { schema: "2.0", body: { elements: [] } },
      "<at id=all> & 'origin'",
      "ou_user",
    );
    expect(card.body).toMatchObject({
      elements: [
        {
          tag: "markdown",
          element_id: "source_badge",
          content: expect.stringContaining("<text_tag"),
        },
        { tag: "markdown", element_id: "requester_mention" },
      ],
    });
    expect(JSON.stringify(card)).not.toContain("<at id=all>");
    expect(JSON.stringify(card)).not.toContain('"extra"');
  });
  it("renders source badges and terminal mentions without mentioning progress", async () => {
    const host = {
      authorize: async () => true,
      send: vi.fn(async () => ({ messageId: "card" })),
      patch: vi.fn(async () => {}),
      live: async () => true,
    };
    const sync = new LarkTurnSync(await ledger(), host);
    const destination = { ...binding, operatorOpenId: "ou_user" };
    await sync.update(
      destination,
      {
        turnId: "t",
        origin: "board-mention",
        state: "running",
        text: "",
      },
      undefined,
      { limit: 20, maxBytes: 12000, progressMessagesEnabled: true },
    );
    expect(JSON.stringify(host.send.mock.calls)).toContain("text_tag");
    expect(JSON.stringify(host.send.mock.calls)).not.toContain("<at id=");
    await sync.update(destination, {
      turnId: "t",
      origin: "board-mention",
      state: "completed",
      text: "Done",
    });
    expect(JSON.stringify(host.patch.mock.calls)).toContain("ou_user");
    expect(classifyTurnSource("task-recovery")).toMatchObject({ category: "supervision" });
    expect(classifyTurnSource("emoji")).toMatchObject({ category: "web", label: "Lark reaction" });
  });
  it("renders actual schema 2.0 callbacks, rather than legacy action containers", () => {
    const card = renderOutputCard(
      LarkOutputSpecSchema.parse({
        pluginId: "p",
        instanceId: "i",
        kind: "action",
        title: "T",
        text: "Text",
        actions: [{ id: "yes", label: "Yes" }],
      }),
    );
    expect(JSON.stringify(card)).toContain('"type":"callback"');
    expect(JSON.stringify(card)).toContain('"tag":"column_set"');
    expect(JSON.stringify(card)).not.toContain('"tag":"action"');
  });
  it("classifies arbitrary origins, filters silent schedules and honors explicit overrides", () => {
    const config = {
      enabled: true,
      sources: { web: true, supervision: true, schedule: true, maintenance: false },
      filterSilentSchedule: true,
    };
    expect(classifyTurnSource("future-origin")).toMatchObject({
      category: "web",
      label: "future-origin",
    });
    expect(shouldSyncTurn(config, { origin: "lark", text: "reply" })).toBe(false);
    expect(shouldSyncTurn(config, { origin: "maintenance", text: "reply" })).toBe(false);
    expect(shouldSyncTurn(config, { origin: "schedule", text: "NO_REPLY" })).toBe(false);
    expect(
      shouldSyncTurn(config, { origin: "schedule", text: "NO_REPLY", syncOverride: true }),
    ).toBe(true);
    expect(shouldSyncTurn(config, { origin: "web", text: "reply", syncOverride: false })).toBe(
      false,
    );
  });
  it("terminalizes orphan cards after restart in place, without replaying turns or new messages", async () => {
    const store = await ledger();
    const host = {
      authorize: async () => true,
      send: vi.fn(async () => ({ messageId: "card" })),
      patch: vi.fn(async () => {}),
      live: async () => false,
    };
    const sync = new LarkTurnSync(store, host);
    await sync.update(
      binding,
      {
        turnId: "turn",
        origin: "api",
        state: "running",
        text: "working",
      },
      undefined,
      { limit: 20, maxBytes: 12000, progressMessagesEnabled: true },
    );
    await new LarkTurnSync(await LarkCapabilityLedger.open(store.filePath), host).recover();
    expect(host.send).toHaveBeenCalledOnce();
    expect(host.patch).toHaveBeenLastCalledWith(
      expect.objectContaining(binding),
      "card",
      expect.objectContaining({ config: { streaming_mode: false, summary: expect.anything() } }),
    );
    expect(JSON.stringify(host.patch.mock.calls)).toContain("interrupted by daemon restart");
    expect(store.list("sync-card")).toHaveLength(1);
  });
  it("bounds trace count and bytes, hides completed trace, and never truncates final output silently", () => {
    expect(boundTrace(["one", "two", "three"], { limit: 2, maxBytes: 30 }, false)).toEqual([
      "two",
      "three",
    ]);
    expect(boundTrace(["one"], { limit: 2, maxBytes: 30, hideOnComplete: true }, true)).toEqual([]);
    expect(
      Buffer.byteLength(
        boundTrace(["a".repeat(100)], { limit: 2, maxBytes: 12 }, false).join("\n"),
      ),
    ).toBeLessThanOrEqual(12);
  });
  it("dispatches generic action/form/info plugin cards durably and locks callbacks", async () => {
    const store = await ledger();
    const host = {
      authorize: async () => true,
      send: vi.fn(async () => ({ messageId: "card" })),
      patch: vi.fn(async () => {}),
      submit: vi.fn(async () => {}),
    };
    const cards = new LarkOutputCards(store, host);
    const spec = {
      pluginId: "custom:triage",
      instanceId: "widget",
      kind: "action" as const,
      title: "Triage",
      text: "Choose",
      actions: [{ id: "yes", label: "Proceed" }],
      operatorOpenId: "ou_u",
    };
    await Promise.all([
      cards.dispatch(binding, "turn", spec),
      cards.dispatch(binding, "turn", spec),
    ]);
    expect(host.send).toHaveBeenCalledOnce();
    expect(
      await cards.respond(
        { ...binding, messageId: "card", operatorOpenId: "ou_other" },
        { actionId: "yes" },
      ),
    ).toBe(false);
    await cards.respond(
      { ...binding, messageId: "card", operatorOpenId: "ou_u" },
      { actionId: "yes" },
    );
    await cards.respond(
      { ...binding, messageId: "card", operatorOpenId: "ou_u" },
      { actionId: "yes" },
    );
    expect(host.submit).toHaveBeenCalledOnce();
    expect(host.patch).toHaveBeenCalledOnce();
  });
  it("reconciles a sent sync card before retrying its pending metadata", async () => {
    const store = await ledger();
    const host = {
      authorize: async () => true,
      send: vi.fn(async () => ({ messageId: "card" })),
      patch: vi.fn(async () => {}),
      live: async () => true,
      delivered: vi.fn(async () => ({ messageId: "card" })),
    };
    const sync = new LarkTurnSync(store, host);
    await sync.update(
      binding,
      {
        turnId: "turn",
        origin: "api",
        state: "running",
        text: "working",
      },
      undefined,
      { limit: 20, maxBytes: 12000, progressMessagesEnabled: true },
    );
    const record = store.list("sync-card")[0]!;
    const { messageId: _messageId, ...prepared } = record.data;
    await store.set("sync-card", record.key, "pending", prepared);
    await sync.update(binding, {
      turnId: "turn",
      origin: "api",
      state: "completed",
      text: "answer",
    });
    expect(host.send).toHaveBeenCalledOnce();
    expect(host.patch).toHaveBeenCalledWith(binding, "card", expect.anything());
  });
  it("does not let another topic consume an output response", async () => {
    const store = await ledger();
    const host = {
      authorize: async () => true,
      send: async () => ({ messageId: "card" }),
      patch: async () => {},
      submit: vi.fn(async () => {}),
    };
    const cards = new LarkOutputCards(store, host);
    await cards.dispatch(binding, "turn", {
      pluginId: "p",
      instanceId: "i",
      kind: "action",
      title: "T",
      text: "Choose",
      actions: [{ id: "yes", label: "Yes" }],
      operatorOpenId: "ou_u",
    });
    expect(
      await cards.respond(
        { ...binding, replyMessageId: "other-topic", messageId: "card", operatorOpenId: "ou_u" },
        { actionId: "yes" },
      ),
    ).toBe(false);
    expect(host.submit).not.toHaveBeenCalled();
  });
});
