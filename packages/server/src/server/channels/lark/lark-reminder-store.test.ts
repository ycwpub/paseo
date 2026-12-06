import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import { LarkReminderStore } from "./lark-reminder-store.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const directory of tempDirs.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("LarkReminderStore", () => {
  test("keeps each reminder in place across toggles, execution updates and restart", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "paseo-lark-reminder-"));
    tempDirs.push(home);
    const store = await LarkReminderStore.open(home);
    const reminders = await Promise.all(
      [0, 1, 2].map(
        async (index) =>
          await store.create(
            {
              name: `reminder-${index}`,
              botId: "bot-1",
              chatId: "oc_test",
              targetOpenIds: ["ou_test"],
              message: "请回复进度",
              frequencySeconds: 60,
              sender: { type: "bot" },
              enabled: true,
            },
            `2026-12-04T00:00:0${index}.000Z`,
          ),
      ),
    );
    const initial = store.list();
    const target = initial[1]!;
    expect(initial.map((reminder) => reminder.id)).toEqual(
      reminders.toReversed().map((reminder) => reminder.id),
    );

    for (const [index, status] of (["paused", "active", "paused"] as const).entries()) {
      await store.update(store.list()[1]!.id, (reminder) => ({
        ...reminder,
        status,
        updatedAt: `2026-12-04T01:00:0${index}.000Z`,
      }));
      expect(store.list()).toEqual(
        initial.map((reminder) =>
          reminder.id === target.id
            ? { ...reminder, status, updatedAt: `2026-12-04T01:00:0${index}.000Z` }
            : reminder,
        ),
      );
    }
    const updated = await store.update(target.id, (reminder) => ({
      ...reminder,
      name: "edited",
      sendCount: 1,
      lastSentAt: "2026-12-04T02:00:00.000Z",
      updatedAt: "2026-12-04T02:00:00.000Z",
    }));
    const expected = initial.map((reminder) => (reminder.id === target.id ? updated : reminder));
    expect(store.list()).toEqual(expected);
    expect((await LarkReminderStore.open(home)).list()).toEqual(expected);
  });
});
