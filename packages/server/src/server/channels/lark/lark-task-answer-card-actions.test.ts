import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { LarkCommandStore } from "./lark-command-store.js";
import { LarkSubstituteModeStore } from "./lark-substitute-mode-store.js";
import { LarkGroupMessageProcessorStore } from "./lark-group-message-processor-store.js";

const input = {
  name: "task",
  description: "",
  command: "task",
  prompt: "",
  enabled: true,
  botId: "bot",
  disclosure: { enabled: true, prompt: "" },
  target: { kind: "workspace" as const, cwd: "/repo", workspaceId: null },
};
const link = { id: "docs", label: "文档", type: "link" as const, url: "https://example.com" };
test.each([LarkCommandStore, LarkSubstituteModeStore, LarkGroupMessageProcessorStore])(
  "task store persists buttons, preserves omitted updates and rejects duplicates",
  async (Store) => {
    const home = await mkdtemp(path.join(tmpdir(), "task-buttons-"));
    const now = "2026-12-17T00:00:00Z";
    try {
      const store = await Store.open(home);
      const task = await store.create({ ...input, answerCardActions: [link] }, now);
      expect(task).toHaveProperty("answerCardActions", [link]);
      await store.update(task.id, input, now);
      expect(store.get(task.id)).toHaveProperty("answerCardActions", [link]);
      await expect(
        store.update(task.id, { ...input, answerCardActions: [link, link] }, now),
      ).rejects.toThrow("ID");
      await expect(
        store.create({ ...input, command: "other", answerCardActions: [link, link] }, now),
      ).rejects.toThrow("ID");
      for (const actions of [[], null, [link]]) {
        await store.update(task.id, { ...input, answerCardActions: actions }, now);
        expect((await Store.open(home)).get(task.id)).toHaveProperty("answerCardActions", actions);
      }
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
);
