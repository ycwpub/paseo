import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LarkUserStore } from "./store.js";
import { LarkUserAccounts } from "./accounts.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const credentials = {
  userId: "42",
  region: "feishu" as const,
  cookies: { session: "private" },
  appKey: "key",
  deviceId: "d",
  csrfToken: "csrf",
  webAppId: "1",
  savedAt: 0,
};
describe("personal login lifecycle", () => {
  it("ignores a completed old login after cancellation while validation is pending", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "paseo-user-login-"));
    try {
      const store = new LarkUserStore(home);
      await store.initialize();
      const finishing = deferred<{
        credentials: typeof credentials;
        account: { userId: string; name: string };
      }>();
      const accounts = new LarkUserAccounts(store, {
        createQr: async () => ({
          qrContent: "qr",
          startedAt: Date.now(),
          cancel() {},
          poll: async () => ({ state: "success" as const, message: "成功" }),
          finish: () => finishing.promise,
        }),
      });
      const login = await accounts.start("feishu");
      const poll = accounts.poll(login.id);
      await Promise.resolve();
      accounts.cancel(login.id);
      finishing.resolve({ credentials, account: { userId: "42", name: "本人" } });
      expect((await poll).state).toBe("cancelled");
      expect(store.snapshot().accounts).toEqual([]);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
  it("never returns transport credentials in failure messages", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "paseo-user-login-"));
    try {
      const store = new LarkUserStore(home);
      await store.initialize();
      const accounts = new LarkUserAccounts(store, {
        createQr: async () => {
          throw new Error("cookie=secret ticket=private https://example/?token=x");
        },
      });
      const login = await accounts.start("lark");
      expect(login.state).toBe("failed");
      expect(JSON.stringify(login)).not.toMatch(/secret|private|token=x/);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
  it("does not replace accounts when cookie import fails and cancels superseded login attempts", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "paseo-user-login-"));
    try {
      const store = new LarkUserStore(home);
      await store.initialize();
      let cancelled = 0;
      const accounts = new LarkUserAccounts(store, {
        createQr: async () => ({
          qrContent: "qr",
          startedAt: Date.now(),
          cancel() {
            cancelled++;
          },
          poll: async () => ({ state: "waiting" as const, message: "待扫码" }),
          finish: async () => ({ credentials, account: { userId: "42", name: "本人" } }),
        }),
        importCookie: async () => {
          throw new Error("bad-cookie");
        },
      });
      const old = await accounts.start("feishu");
      await accounts.start("feishu");
      expect(cancelled).toBe(1);
      expect((await accounts.poll(old.id)).state).toBe("cancelled");
      await expect(accounts.import("feishu", "session=secret")).rejects.toThrow("个人账号");
      expect(store.snapshot().accounts).toEqual([]);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});
