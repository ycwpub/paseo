import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { LarkUserIdentityService } from "./user-session/service.js";
import { LarkWorkbenchService } from "./lark-workbench-service.js";
import { LarkWorkbenchStore } from "./lark-workbench-store.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});
async function setup() {
  const home = await mkdtemp(path.join(os.tmpdir(), "workbench-configure-concurrency-"));
  const identity = new LarkUserIdentityService(home, {
    createClient: () => ({
      start: (handler) => handler.onStatus({ state: "connected" }),
      stop: () => {},
      reconnect: () => {},
      sendText: async () => ({ messageId: "unused" }),
    }),
    run: async () => {
      throw new Error("Configure must not run tasks");
    },
  });
  await identity.initialize();
  const account = await identity.store.connect({
    account: { userId: "1", name: "Owner" },
    credentials: {
      region: "feishu",
      userId: "1",
      cookies: { session: "test" },
      savedAt: 1,
      appKey: "key",
      csrfToken: "csrf",
      deviceId: "d",
      webAppId: "1",
    },
  });
  const service = new LarkWorkbenchService(home, {
    identity,
    runAI: async () => {
      throw new Error("Configure must not run AI");
    },
    bindConversation: async () => ({}),
  });
  await service.initialize();
  await service.store.configure({
    accountId: account.id,
    enabled: true,
    watchedChatIds: ["old-chat"],
    watchedUserIds: ["old-user"],
  });
  cleanup.push(async () => {
    service.stop();
    await identity.stop();
    await rm(home, { recursive: true, force: true });
  });
  return { home, service, accountId: account.id };
}

it("does not restore enabled when disable and watch patches run concurrently", async () => {
  const { home, service, accountId } = await setup();
  const results = await Promise.all([
    service.manage("disable", { op: "configure", accountId, config: { enabled: false } }),
    service.manage("watch", { op: "configure", accountId, config: { watchedUserIds: ["2"] } }),
  ]);
  expect(results.map((result) => result.error)).toEqual([null, null]);
  expect(service.store.config(accountId)).toMatchObject({ enabled: false, watchedUserIds: ["2"] });
  const reopened = new LarkWorkbenchStore(home);
  await reopened.initialize();
  expect(reopened.config(accountId)).toMatchObject({ enabled: false, watchedUserIds: ["2"] });
});

it("preserves both independent watch-list patches in concurrent manage requests", async () => {
  const { home, service, accountId } = await setup();
  const results = await Promise.all([
    service.manage("chat", { op: "configure", accountId, config: { watchedChatIds: ["10"] } }),
    service.manage("user", { op: "configure", accountId, config: { watchedUserIds: ["2"] } }),
  ]);
  expect(results.map((result) => result.error)).toEqual([null, null]);
  const reopened = new LarkWorkbenchStore(home);
  await reopened.initialize();
  expect(reopened.config(accountId)).toMatchObject({
    enabled: true,
    watchedChatIds: ["10"],
    watchedUserIds: ["2"],
  });
});

it("defaults a first partial store patch to disabled inside the transaction", async () => {
  const { service } = await setup();
  const result = await service.store.configure({ accountId: "new-account", watchedUserIds: ["2"] });
  expect(result).toEqual({ accountId: "new-account", enabled: false, watchedUserIds: ["2"] });
});
