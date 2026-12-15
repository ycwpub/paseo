import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, expect, test, vi } from "vitest";
import { LarkChannelStore } from "./lark-channel-store.js";
import { LarkCapabilityLedger } from "./agent-dock/ledger.js";
import { LarkTurnSync } from "./agent-dock/output.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
async function home() {
  const dir = await mkdtemp(path.join(tmpdir(), "paseo-lark-progress-"));
  dirs.push(dir);
  return dir;
}
const logger = pino({ level: "silent" });
const binding = {
  botId: "bot",
  appId: "app",
  chatId: "chat",
  agentId: "agent",
  replyMessageId: "root",
};

test("defaults off, persists independently, preserves omitted updates and reloads legacy configs off", async () => {
  const paseoHome = await home();
  const store = await LarkChannelStore.open({ paseoHome, logger });
  const first = await store.configure({ createNew: true });
  await store.configure({ createNew: true });
  expect(store.getStatus().bots.map((bot) => bot.progressMessagesEnabled)).toEqual([false, false]);
  await store.configure({ botId: first.id, progressMessagesEnabled: true });
  await store.configure({ botId: first.id, name: "renamed" });
  const reopened = await LarkChannelStore.open({ paseoHome, logger });
  expect(reopened.getStatus().bots.map((bot) => bot.progressMessagesEnabled)).toEqual([
    true,
    false,
  ]);
  await reopened.configure({ botId: first.id, progressMessagesEnabled: false });
  expect(reopened.getStatus().bots[0]?.progressMessagesEnabled).toBe(false);
  const payload = JSON.parse(await readFile(store.getFilePath(), "utf8"));
  delete payload.bots[0].config.progressMessagesEnabled;
  await writeFile(store.getFilePath(), JSON.stringify(payload));
  const legacy = await LarkChannelStore.open({ paseoHome, logger });
  expect(legacy.getStatus().bots[0]?.progressMessagesEnabled).toBe(false);
});

test.each([undefined, false])(
  "suppresses progress and terminal traces when preference is %s",
  async (enabled) => {
    const ledger = await LarkCapabilityLedger.open(path.join(await home(), "ledger.json"));
    const host = {
      authorize: async () => true,
      send: vi.fn(async () => ({ messageId: "message" })),
      patch: vi.fn(async () => {}),
      live: async () => true,
    };
    const sync = new LarkTurnSync(ledger, host);
    const policy = {
      limit: 20,
      maxBytes: 12000,
      hideOnComplete: false,
      progressMessagesEnabled: enabled,
    };
    for (const state of ["queued", "running"] as const)
      await sync.update(
        binding,
        { turnId: "turn", origin: "web", state, text: "intermediate", trace: ["thought"] },
        undefined,
        policy,
      );
    expect(host.send).not.toHaveBeenCalled();
    expect(ledger.list("sync-card")).toHaveLength(0);
    await sync.update(
      binding,
      {
        turnId: "turn",
        origin: "web",
        state: "completed",
        text: "final answer",
        trace: ["thought"],
      },
      undefined,
      policy,
    );
    expect(host.send).toHaveBeenCalledOnce();
    expect(JSON.stringify(host.send.mock.calls)).toContain("final answer");
    expect(JSON.stringify(host.send.mock.calls)).not.toContain("thought");
    expect(JSON.stringify(host.send.mock.calls)).not.toContain("intermediate");
    expect(JSON.stringify(host.send.mock.calls)).toContain('"streaming_mode":false');
  },
);

test("enabled progress updates in place and disabling it removes traces on completion", async () => {
  const host = {
    authorize: async () => true,
    send: vi.fn(async () => ({ messageId: "message" })),
    patch: vi.fn(async () => {}),
    live: async () => true,
  };
  const sync = new LarkTurnSync(
    await LarkCapabilityLedger.open(path.join(await home(), "ledger.json")),
    host,
  );
  await sync.update(
    binding,
    { turnId: "turn", origin: "web", state: "running", text: "working", trace: ["thought"] },
    undefined,
    { limit: 20, maxBytes: 12000, progressMessagesEnabled: true },
  );
  expect(JSON.stringify(host.send.mock.calls)).toContain("thought");
  await sync.update(
    binding,
    { turnId: "turn", origin: "web", state: "completed", text: "answer", trace: ["thought"] },
    undefined,
    { limit: 20, maxBytes: 12000, hideOnComplete: false, progressMessagesEnabled: false },
  );
  expect(host.send).toHaveBeenCalledOnce();
  expect(JSON.stringify(host.patch.mock.calls)).toContain("answer");
  expect(JSON.stringify(host.patch.mock.calls)).not.toContain("thought");
});

test.each(["failed", "interrupted"] as const)(
  "still delivers %s results with progress disabled",
  async (state) => {
    const host = {
      authorize: async () => true,
      send: vi.fn(async () => ({ messageId: "message" })),
      patch: async () => {},
      live: async () => true,
    };
    const sync = new LarkTurnSync(
      await LarkCapabilityLedger.open(path.join(await home(), "ledger.json")),
      host,
    );
    await sync.update(binding, { turnId: "turn", origin: "web", state, text: "result" });
    expect(JSON.stringify(host.send.mock.calls)).toContain("result");
  },
);
