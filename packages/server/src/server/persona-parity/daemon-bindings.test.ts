import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import pino from "pino";
import { expect, test, vi } from "vitest";
import { openDaemonDatabase } from "../database/index.js";
import { PersonaParityRuntime, personaParitySchemas } from "./runtime.js";
import { daemonChannelBindings } from "./daemon-channels.js";
import { configuredTranscription, connectorSubscriptions } from "./configured-media.js";

const logger = pino({ level: "silent" });
test("trusted channel routes reject wire account replacement and observe revocation", async () => {
  let live = true;
  const port = {
    kind: "lark" as const,
    account: "app",
    actorId: "owner-user",
    senderId: "lark-bot:app",
    capabilities: ["read" as const],
    assertCurrent: () => {
      if (!live) throw new Error("revoked");
    },
    readOriginals: async () => ({
      originals: [
        {
          id: "om_1",
          version: "v1",
          changedAt: 1,
          body: "original",
          raw: {},
          sourceUrl: "lark://message/om_1",
        },
      ],
      cursor: "1",
      hasMore: false,
    }),
    prepare: vi.fn(),
  };
  const createOriginalsPort = vi.fn(() => port);
  const bindings = daemonChannelBindings({
    routes: [
      {
        kind: "lark",
        connectorId: "native",
        account: "app",
        actorId: "owner-user",
        credentialRef: "daemon:channel",
        botId: "bot",
        chatId: "chat",
        chatType: "group",
      },
    ],
    allows: () => live,
    resolvePermission: async () => null,
    lark: () => ({ createOriginalsPort }),
    wecom: () => undefined,
  });
  const source = {
    ownerId: "owner",
    scopeId: "personal:owner",
    connectorId: "native",
    kind: "lark" as const,
    account: "app",
    credentialRef: "daemon:channel",
    settings: {},
    enabled: true,
  };
  const adapter = await bindings.factories.lark!(source);
  expect((await adapter.readPage({ cursor: null, limit: 10 })).events[0]?.body).toBe("original");
  expect(createOriginalsPort).toHaveBeenCalledOnce();
  await expect(bindings.factories.lark!({ ...source, account: "other" })).rejects.toThrow(
    /binding/,
  );
  live = false;
  await expect(adapter.readPage({ cursor: null, limit: 10 })).rejects.toThrow();
});

test("configured STT verifies the retained PCM bytes and closes its session", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "persona-stt-"));
  const bytes = Buffer.alloc(480, 1),
    file = path.join(root, "segment");
  writeFileSync(file, bytes);
  const session = Object.assign(new EventEmitter(), {
    requiredSampleRate: 24000,
    connect: async () => {},
    appendPcm16: vi.fn(),
    commit() {
      this.emit("transcript", { segmentId: "one", transcript: "verified speech", isFinal: true });
    },
    clear() {},
    close: vi.fn(),
  });
  const port = configuredTranscription({
    logger,
    assertAuthorized: () => {},
    resolve: () => ({ id: "fixture", createSession: () => session }),
    language: () => "en",
  });
  const input = {
    ownerId: "owner",
    key: "stt",
    recording: {} as never,
    segments: [
      {
        path: file,
        segment: { sequence: 0, mime: "audio/pcm", startMs: 0, endMs: 10 },
        ack: { sha256: createHash("sha256").update(bytes).digest("hex") },
      },
    ],
  } as Parameters<typeof port.transcribe>[0];
  try {
    expect(await port.transcribe(input)).toMatchObject({
      lines: [{ sequence: 0, text: "verified speech" }],
    });
    expect(session.close).toHaveBeenCalledOnce();
    writeFileSync(file, Buffer.alloc(480, 2));
    await expect(port.transcribe(input)).rejects.toThrow(/integrity/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("subscriptions use allowlisted readonly SPI and independent physical Inbox/KB receipts", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "persona-subscriptions-"));
  const database = openDaemonDatabase({
    path: path.join(root, "paseo.db"),
    modules: personaParitySchemas,
    logger,
  });
  const runtime = new PersonaParityRuntime({ database, root });
  const ports = connectorSubscriptions({
    runtime: () => runtime,
    assertAuthorized: () => {},
    tools: [],
  });
  const input = {
    ownerId: "owner",
    sourceId: "feed",
    key: "delivery",
    subscriptionId: "sub",
    item: {
      id: "item",
      title: "Fact",
      body: "Original fact",
      time: "2026-12-12T00:00:00Z",
      attachments: [],
    },
  } as Parameters<typeof ports.deliver>[0];
  try {
    const inbox = await ports.deliver({ ...input, destination: "inbox" });
    const kb = await ports.deliver({ ...input, destination: "kb" });
    expect(inbox.receiptId).not.toBe(kb.receiptId);
    expect(await ports.deliver({ ...input, destination: "kb" })).toEqual(kb);
    database.write((sql) => sql.run("DELETE FROM persona_host_effects WHERE kind='subscription'"));
    expect(await ports.deliver({ ...input, destination: "kb" })).toEqual(kb);
    expect(await ports.deliver({ ...input, destination: "inbox" })).toEqual(inbox);
    expect(runtime.inbox.list({ ownerId: "owner", scopeId: "personal:owner" })).toHaveLength(1);
    await expect(
      ports.runTool({ ownerId: "owner", tool: "forged", args: {}, key: "q" }),
    ).rejects.toThrow(/allowlist/);
  } finally {
    await runtime.close();
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
});
