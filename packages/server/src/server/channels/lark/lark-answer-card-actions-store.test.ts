import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { expect, it } from "vitest";
import { LarkChannelStore } from "./lark-channel-store.js";

it("persists per-bot actions, preserves omitted updates, and atomically rejects invalid actions", async () => {
  const paseoHome = await mkdtemp(path.join(tmpdir(), "lark-actions-"));
  const options = { paseoHome, logger: pino({ level: "silent" }) };
  try {
    const store = await LarkChannelStore.open(options);
    const actions = [
      { id: "docs", type: "link" as const, label: "文档", url: "https://example.com" },
    ];
    const first = await store.configure({ createNew: true, answerCardActions: actions });
    const second = await store.configure({ createNew: true });
    await store.configure({ botId: first.id, name: "重命名" });
    const reopened = await LarkChannelStore.open(options);
    expect(reopened.getStatus().bots.find((b) => b.id === first.id)?.answerCardActions).toEqual(
      actions,
    );
    expect(reopened.getBot(second.id)?.config.answerCardActions).toBeUndefined();
    await expect(
      reopened.configure({ botId: first.id, answerCardActions: [...actions, ...actions] }),
    ).rejects.toThrow("ID");
    expect(reopened.getBot(first.id)?.config.answerCardActions).toEqual(actions);
    await reopened.configure({ botId: first.id, answerCardActions: [] });
    expect((await LarkChannelStore.open(options)).getStatus().answerCardActions).toEqual([]);
  } finally {
    await rm(paseoHome, { recursive: true, force: true });
  }
});
