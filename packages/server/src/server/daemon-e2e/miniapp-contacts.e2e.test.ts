import { mkdtemp, rm, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { createTestPaseoDaemon, type TestPaseoDaemon } from "../test-utils/paseo-daemon.js";
import { DaemonClient } from "../test-utils/daemon-client.js";
import type { MiniappDirectory } from "@getpaseo/protocol/messages";

test("shares Host contacts between real websocket clients and reloads after daemon restart", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "miniapp-daemon-e2e-"));
  const staticDir = path.join(root, "static");
  let daemon: TestPaseoDaemon | undefined;
  const clients: DaemonClient[] = [];
  async function connect() {
    const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon!.port}/ws` });
    clients.push(client);
    await client.connect();
    return client;
  }
  try {
    daemon = await createTestPaseoDaemon({ paseoHomeRoot: root, staticDir, cleanup: false });
    const first = await connect();
    const second = await connect();
    const legacy = new DaemonClient({
      url: `ws://127.0.0.1:${daemon.port}/ws`,
      appVersion: "0.3.0",
      capabilities: { owned_subscriptions: false },
    });
    clients.push(legacy);
    await legacy.connect();
    const legacyPushes: unknown[] = [];
    legacy.on("channel.miniapp.directory.changed", (message) => legacyPushes.push(message));
    const subscription = second.observeEvents(["channel.miniapp.directory.changed"]);
    await subscription.ready;
    const pushes: MiniappDirectory[] = [];
    second.on("channel.miniapp.directory.changed", (message) => {
      if (message.type === "channel.miniapp.directory.changed")
        pushes.push(message.payload.directory);
    });
    expect((await first.listMiniappContacts()).directory).toEqual({ contacts: [], revision: 0 });
    const created = await first.createMiniappContact({ name: "真实小程序", appId: "tt_real_001" });
    expect(created.error).toBeNull();
    expect(created.directory?.contacts).toHaveLength(1);
    await expect.poll(() => pushes.at(-1)).toEqual(created.directory);
    expect((await second.listMiniappContacts()).directory).toEqual(created.directory);
    // A correlated response also proves earlier frames on this socket have been delivered.
    expect((await legacy.listMiniappContacts()).directory).toEqual(created.directory);
    expect(legacyPushes).toEqual([]);
    const id = created.directory!.contacts[0]!.id;
    const updated = await second.updateMiniappContact(id, {
      name: "修改名称",
      appId: "wx_real_002",
    });
    expect(updated.error).toBeNull();
    expect((await first.listMiniappContacts()).directory).toEqual(updated.directory);
    const duplicate = await first.createMiniappContact({ name: "重复名称", appId: "wx_real_002" });
    expect(duplicate.error).toContain("已存在");
    expect((await second.listMiniappContacts()).directory).toEqual(updated.directory);
    const persisted = JSON.parse(
      await readFile(path.join(daemon.paseoHome, "channels", "miniapp-contacts.json"), "utf8"),
    );
    expect(persisted.contacts).toEqual(updated.directory!.contacts);
    await subscription.release();
    await first.close();
    await second.close();
    await daemon.close();
    daemon = await createTestPaseoDaemon({ paseoHomeRoot: root, staticDir, cleanup: false });
    const restarted = await connect();
    expect((await restarted.listMiniappContacts()).directory).toEqual(updated.directory);
    const deleted = await restarted.deleteMiniappContacts([id]);
    expect(deleted.directory).toEqual({ contacts: [], revision: 3 });
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => undefined)));
    await daemon?.close();
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);
