import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { expect, test } from "vitest";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import { MiniappContactSession } from "./miniapp-contact-session.js";
import { MiniappContactStore } from "./miniapp-contact-store.js";

test("returns correlated snapshots for CRUD, errors and emits durable changes", async () => {
  const paseoHome = await mkdtemp(path.join(os.tmpdir(), "miniapp-session-"));
  try {
    const logger = pino({ level: "silent" });
    const store = await MiniappContactStore.open({ paseoHome, logger });
    const messages: SessionOutboundMessage[] = [];
    const session = new MiniappContactSession({
      store,
      logger,
      host: { emit: (message) => messages.push(message) },
    });
    const changed: unknown[] = [];
    store.onChanged((directory) => changed.push(directory));
    await session.handleRequest({
      type: "channel.miniapp.directory.list.request",
      requestId: "list",
    });
    expect(messages.pop()).toEqual({
      type: "channel.miniapp.directory.list.response",
      payload: { requestId: "list", directory: { contacts: [], revision: 0 }, error: null },
    });
    await session.handleRequest({
      type: "channel.miniapp.directory.create.request",
      requestId: "create",
      input: { name: "名称", appId: "tt001" },
    });
    expect(messages.pop()).toMatchObject({
      type: "channel.miniapp.directory.create.response",
      payload: { requestId: "create", error: null },
    });
    expect(changed).toHaveLength(1);
    const id = store.getState().contacts[0]!.id;
    await session.handleRequest({
      type: "channel.miniapp.directory.update.request",
      requestId: "update",
      id,
      input: { name: "修改", appId: "wx002" },
    });
    expect(messages.pop()).toMatchObject({
      type: "channel.miniapp.directory.update.response",
      payload: { directory: { revision: 2, contacts: [{ id, name: "修改", appId: "wx002" }] } },
    });
    await session.handleRequest({
      type: "channel.miniapp.directory.create.request",
      requestId: "duplicate",
      input: { name: "重复", appId: "wx002" },
    });
    expect(messages.pop()).toMatchObject({
      payload: { requestId: "duplicate", directory: null, error: "AppID 已存在：wx002" },
    });
    expect(changed).toHaveLength(2);
    await session.handleRequest({
      type: "channel.miniapp.directory.delete.request",
      requestId: "delete",
      ids: [id],
    });
    expect(messages.pop()).toEqual({
      type: "channel.miniapp.directory.delete.response",
      payload: { requestId: "delete", directory: { contacts: [], revision: 3 }, error: null },
    });
  } finally {
    await rm(paseoHome, { recursive: true, force: true });
  }
});
