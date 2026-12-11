import { mkdtemp, readFile, stat, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LarkUserStore } from "./store.js";

const homes: string[] = [];
describe("personal session private storage", () => {
  afterEach(async () => {
    await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
  });
  it("atomically persists credentials with private permissions and excludes them from public reads", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "paseo-personal-store-"));
    homes.push(home);
    const store = new LarkUserStore(home);
    await store.initialize();
    const account = await store.connect({
      account: { userId: "42", name: "本人" },
      credentials: {
        userId: "42",
        region: "feishu",
        cookies: { session: "secret-cookie" },
        deviceId: "d",
        appKey: "secret-key",
        csrfToken: "secret-csrf",
        webAppId: "1",
        savedAt: 1,
      },
    });
    expect(JSON.stringify(store.snapshot())).not.toContain("secret");
    const file = store.filePath;
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await readFile(file, "utf8")).toContain("secret-cookie");
    const reopened = new LarkUserStore(home);
    await reopened.initialize();
    expect(reopened.credentials(account.id)?.cookies.session).toBe("secret-cookie");
    await reopened.disconnect(account.id);
    expect(reopened.credentials(account.id)).toBeUndefined();
    expect(reopened.account(account.id)?.version).toBe(account.version + 1);
    expect(await readFile(file, "utf8")).not.toContain("secret-cookie");
  });
  it("serializes concurrent writes without losing accounts and keeps numeric user IDs distinct by region", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "paseo-personal-store-"));
    homes.push(home);
    const store = new LarkUserStore(home);
    await store.initialize();
    await Promise.all(
      ["feishu", "lark"].map((region) =>
        store.connect({
          account: { userId: "42", name: region },
          credentials: {
            userId: "42",
            region: region as "feishu" | "lark",
            cookies: { session: "s" },
            deviceId: "d",
            appKey: "k",
            csrfToken: "c",
            webAppId: "1",
            savedAt: 1,
          },
        }),
      ),
    );
    const reopened = new LarkUserStore(home);
    await reopened.initialize();
    expect(reopened.snapshot().accounts).toHaveLength(2);
  });
});
