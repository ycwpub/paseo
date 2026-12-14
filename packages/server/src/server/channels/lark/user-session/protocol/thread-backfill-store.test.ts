import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { LarkThreadBackfillStore, type ThreadBackfillState } from "./thread-backfill-store.js";

const state: ThreadBackfillState = {
  version: 1,
  kind: "main",
  end: 1848045,
  sinceMs: 1800000000000,
  ranges: [{ lower: 1, upper: 1847645 }],
  roots: [{ id: "old-root", sinceMs: 1800000000000 }],
  nextRoot: 1,
  refreshEnd: 1,
};
it("physically reopens private checkpoints and isolates accounts, versions and chats", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "personal-index-"));
  try {
    const store = new LarkThreadBackfillStore(directory, "account", 1);
    await store.save("chat", state);
    expect(await new LarkThreadBackfillStore(directory, "account", 1).load("chat")).toEqual(state);
    expect(await store.load("other-chat")).toBeUndefined();
    expect(
      await new LarkThreadBackfillStore(directory, "other-account", 1).load("chat"),
    ).toBeUndefined();
    expect(await new LarkThreadBackfillStore(directory, "account", 2).load("chat")).toBeUndefined();
    const [accountDirectory] = await readdir(path.join(directory, "thread-backfill"));
    const folder = path.join(directory, "thread-backfill", accountDirectory!);
    const [filename] = await readdir(folder);
    if (process.platform !== "win32") {
      expect((await stat(folder)).mode & 0o777).toBe(0o700);
      expect((await stat(path.join(folder, filename!))).mode & 0o777).toBe(0o600);
    }
    expect(JSON.parse(await readFile(path.join(folder, filename!), "utf8"))).toEqual(state);
    await store.save("chat", { ...state, nextRoot: 0 });
    expect(await readdir(folder)).toEqual([filename]);
    expect(await new LarkThreadBackfillStore(directory, "account", 1).load("chat")).toEqual({
      ...state,
      nextRoot: 0,
    });
    await writeFile(path.join(folder, filename!), "{broken");
    await expect(store.load("chat")).rejects.toThrow();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
