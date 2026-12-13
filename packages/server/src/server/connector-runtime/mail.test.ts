import { createServer, type Socket } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { expect, test } from "vitest";
import { openDaemonDatabase } from "../database/index.js";
import { connectorRuntimeSchema } from "./schema.js";
import { createMailConnector } from "./mail-connector.js";
import { MailSendService } from "./mail-send.js";
import { MailAttachmentStore } from "./mail-artifacts.js";

const mime = Buffer.from(
  "From: Alice <alice@example.com>\r\nTo: bob@example.com\r\nSubject: =?UTF-8?B?UmV2aWV3?=\r\nMessage-ID: <original@example.com>\r\nDate: Sat, 12 Dec 2026 00:00:00 +0000\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\noriginal MIME body\r\n",
);
async function imapFixture(
  dropAppendAck = false,
  original = mime,
  behavior: { searchIds?: number[]; failSearch?: boolean } = {},
) {
  const content = original;
  const sockets = new Set<Socket>(),
    commands: string[] = [];
  let append = false,
    appendCount = 0,
    notifications = 0;
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.write("* OK local IMAP fixture\r\n");
    let data = Buffer.alloc(0),
      literal = 0,
      appendTag = "",
      idleTag = "";
    function commandReply(tag: string, command: string) {
      if (command.startsWith("CAPABILITY"))
        socket.write(`* CAPABILITY IMAP4rev1 IDLE\r\n${tag} OK capabilities\r\n`);
      else if (command.startsWith("LOGIN") || command.startsWith("AUTHENTICATE"))
        socket.write(`${tag} OK authenticated\r\n`);
      else if (/^(SELECT|EXAMINE)/.test(command))
        socket.write(
          `* FLAGS (\\Seen)\r\n* 1 EXISTS\r\n* OK [UIDVALIDITY 1] valid\r\n* OK [UIDNEXT 2] next\r\n${tag} OK [READ-ONLY] opened\r\n`,
        );
      else if (command === 'LIST "" ""')
        socket.write(`* LIST () "/" ""\r\n${tag} OK namespace\r\n`);
      else if (command.startsWith("LIST"))
        socket.write(
          `* LIST (\\HasNoChildren) "/" "INBOX"\r\n* LIST (\\HasNoChildren) "/" "Archive"\r\n${tag} OK listed\r\n`,
        );
      else if (command.startsWith("UID SEARCH"))
        socket.write(
          behavior.failSearch
            ? `${tag} NO search unavailable\r\n`
            : `* SEARCH ${(behavior.searchIds ?? [1]).join(" ")}\r\n${tag} OK searched\r\n`,
        );
      else if (command.startsWith("UID FETCH")) {
        const uid = Number(command.match(/^UID FETCH (\d+)/)?.[1] ?? 1);
        if (/BODY\[\]|BODY\.PEEK\[\]/.test(command))
          socket.write(
            Buffer.concat([
              Buffer.from(
                `* 1 FETCH (UID ${uid} RFC822.SIZE ${content.length} INTERNALDATE "12-Dec-2026 00:00:00 +0000" FLAGS (\\Seen) BODY[] {${content.length}}\r\n`,
              ),
              content,
              Buffer.from(`)\r\n${tag} OK fetched\r\n`),
            ]),
          );
        else
          socket.write(
            `* 1 FETCH (UID ${uid} RFC822.SIZE ${content.length} FLAGS (\\Seen))\r\n${tag} OK fetched\r\n`,
          );
      } else if (command.startsWith("IDLE")) {
        idleTag = tag;
        socket.write("+ idling\r\n");
        setTimeout(() => {
          if (!socket.destroyed) {
            notifications++;
            socket.write("* 2 EXISTS\r\n");
          }
        }, 30);
      } else if (command.startsWith("APPEND")) {
        appendTag = tag;
        literal = Number(command.match(/\{(\d+)\}/)?.[1]);
        socket.write("+ ready\r\n");
      } else if (command.startsWith("LOGOUT")) socket.end(`* BYE bye\r\n${tag} OK logout\r\n`);
      else socket.write(`${tag} OK complete\r\n`);
    }
    socket.on("data", (chunk) => {
      data = Buffer.concat([data, chunk]);
      while (data.length) {
        if (literal) {
          if (data.length < literal + 2) return;
          data = data.subarray(literal + 2);
          literal = 0;
          append = true;
          appendCount++;
          if (dropAppendAck) socket.destroy();
          else socket.write(`${appendTag} OK [APPENDUID 1 2] appended\r\n`);
          continue;
        }
        const end = data.indexOf("\r\n");
        if (end < 0) return;
        const line = data.subarray(0, end).toString();
        data = data.subarray(end + 2);
        commands.push(line);
        if (line === "DONE") {
          socket.write(`${idleTag} OK idle complete\r\n`);
          continue;
        }
        const [tag, ...parts] = line.split(" "),
          command = parts.join(" ");
        commandReply(tag!, command);
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as { port: number }).port,
    commands,
    appended: () => append,
    notifications: () => notifications,
    appendCount: () => appendCount,
    close: async () => {
      sockets.forEach((socket) => socket.destroy());
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test("mail search and folder discovery retain durable bounded attachment bytes with owner fencing", async () => {
  const original = Buffer.from(
    'From: a@example.com\r\nSubject: Files\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=x\r\n\r\n--x\r\nContent-Type: text/plain\r\n\r\nbody\r\n--x\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename="proof.bin"\r\nContent-Transfer-Encoding: base64\r\n\r\nAAECA/8=\r\n--x--\r\n',
  );
  const fixture = await imapFixture(false, original);
  const dir = mkdtempSync(path.join(tmpdir(), "paseo-mail-artifacts-"));
  const file = path.join(dir, "db"),
    identity = { ownerId: "owner", scopeId: "scope", connectorId: "mail" };
  let db = openDaemonDatabase({
    path: file,
    modules: [connectorRuntimeSchema],
    logger: pino({ level: "silent" }),
  });
  let allowed = true;
  const makeStore = () =>
    new MailAttachmentStore({ db, identity, authorize: () => allowed, maxBytes: 1024 });
  const adapter = createMailConnector({
    id: "mail",
    account: "a",
    mailboxes: ["INBOX"],
    artifacts: makeStore(),
    imap: {
      host: "127.0.0.1",
      port: fixture.port,
      secure: false,
      auth: { user: "a", pass: "b" },
      logger: false,
    },
  });
  try {
    const folders = await adapter.search!({ operation: "folders" });
    expect(folders).toMatchObject({ folders: [{ path: "INBOX" }, { path: "Archive" }] });
    const result = await adapter.search!({
      operation: "messages",
      mailbox: "INBOX",
      query: "Files",
      limit: 1,
    });
    expect(result).toMatchObject({ events: [{ attachments: [{ name: "proof.bin", size: 5 }] }] });
    const page = await adapter.readPage({ cursor: null, limit: 1 });
    const ref = page.events[0]!.attachments[0]!.sourceRef!;
    expect(await adapter.files!({ ref })).toMatchObject({ contentBase64: "AAECA/8=" });
    db.close();
    db = openDaemonDatabase({
      path: file,
      modules: [connectorRuntimeSchema],
      logger: pino({ level: "silent" }),
    });
    expect(makeStore().read(ref).contentBase64).toBe("AAECA/8=");
    const foreign = new MailAttachmentStore({
      db,
      identity: { ...identity, ownerId: "other" },
      authorize: () => true,
    });
    expect(() => foreign.read(ref)).toThrow(/not found/i);
    expect(() => makeStore().put("oversized", "x", "text/plain", Buffer.alloc(2048))).toThrow(
      /budget/i,
    );
    const full = new MailAttachmentStore({
      db,
      identity,
      authorize: () => true,
      maxSourceBytes: 5,
    });
    expect(() => full.put("another", "x", "text/plain", Buffer.from([1]))).toThrow(
      /storage budget/,
    );
    const missing = createMailConnector({
      id: "no-store",
      account: "a",
      mailboxes: ["INBOX"],
      imap: {
        host: "127.0.0.1",
        port: fixture.port,
        secure: false,
        auth: { user: "a", pass: "b" },
        logger: false,
      },
    });
    try {
      await expect(missing.readPage({ cursor: null, limit: 1 })).rejects.toThrow(
        /store is not installed/,
      );
    } finally {
      missing.close!();
    }
    allowed = false;
    expect(() => makeStore().read(ref)).toThrow(/revoked/i);
    await expect(
      adapter.search!({ operation: "messages", mailbox: "unknown", query: "x" }),
    ).rejects.toThrow(/mailbox/i);
    expect(fixture.commands.some((line) => line.includes("BODY.PEEK"))).toBe(true);
  } finally {
    adapter.close!();
    db.close();
    await fixture.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("mail UID search paginates to empty, propagates IMAP errors and handles cancellation", async () => {
  const behavior = { searchIds: [1, 2, 3], failSearch: false };
  const fixture = await imapFixture(false, mime, behavior);
  const adapter = createMailConnector({
    id: "mail",
    account: "a",
    mailboxes: ["INBOX"],
    imap: {
      host: "127.0.0.1",
      port: fixture.port,
      secure: false,
      auth: { user: "a", pass: "b" },
      logger: false,
    },
  });
  const search = (beforeUid?: number) =>
    adapter.search!({
      operation: "messages",
      mailbox: "INBOX",
      query: "Review",
      limit: 2,
      ...(beforeUid ? { beforeUid } : {}),
    });
  try {
    expect(await search()).toMatchObject({
      events: [{ raw: { uid: 2 } }, { raw: { uid: 3 } }],
      beforeUid: 2,
      hasMore: true,
    });
    expect(await search(2)).toMatchObject({
      events: [{ raw: { uid: 1 } }],
      beforeUid: 1,
      hasMore: false,
    });
    expect(await search(1)).toMatchObject({ events: [], hasMore: false });
    behavior.searchIds = [];
    expect(await search()).toMatchObject({ events: [], beforeUid: null, hasMore: false });
    behavior.failSearch = true;
    await expect(search()).rejects.toThrow();
    const controller = new AbortController();
    controller.abort();
    await expect(adapter.search!({ operation: "folders" }, controller.signal)).rejects.toThrow();
  } finally {
    adapter.close!();
    await fixture.close();
  }
});

test("real IMAP socket reads MIME from two mailboxes and receives IDLE notifications", async () => {
  const fixture = await imapFixture();
  const adapter = createMailConnector({
    id: "mail",
    account: "alice",
    mailboxes: ["INBOX", "Archive"],
    imap: {
      host: "127.0.0.1",
      port: fixture.port,
      secure: false,
      auth: { user: "alice", pass: "test" },
      logger: false,
    },
  });
  try {
    const first = await adapter.readPage({ cursor: null, limit: 1 });
    expect(first.events[0]?.body).toContain("original MIME body");
    expect(first.hasMore).toBe(true);
    const second = await adapter.readPage({ cursor: first.cursor, limit: 1 });
    expect(second.events[0]?.source.item).not.toBe(first.events[0]?.source.item);
    expect(second.hasMore).toBe(false);
    const controller = new AbortController();
    let changes = 0;
    await adapter.watch!(async () => {
      changes++;
      if (fixture.notifications() > 0) controller.abort();
    }, controller.signal);
    expect(changes).toBeGreaterThan(0);
    expect(fixture.commands.filter((line) => line.includes("IDLE"))).toHaveLength(2);
    expect(fixture.notifications()).toBeGreaterThan(0);
  } finally {
    adapter.close!();
    await fixture.close();
  }
});

test("lost Sent append acknowledgement is durable unknown and never appends or sends twice", async () => {
  const fixture = await imapFixture(true);
  let deliveries = 0;
  const sockets = new Set<Socket>();
  const smtp = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.write("220 local\r\n");
    let buffer = "",
      body = false;
    socket.on("data", (chunk) => {
      buffer += chunk.toString();
      while (buffer.includes("\r\n")) {
        const end = buffer.indexOf("\r\n"),
          line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (body) {
          if (line === ".") {
            deliveries++;
            body = false;
            socket.write("250 accepted\r\n");
          }
        } else if (line.startsWith("EHLO")) socket.write("250 local\r\n");
        else if (line === "DATA") {
          body = true;
          socket.write("354 body\r\n");
        } else socket.write("250 OK\r\n");
      }
    });
  });
  await new Promise<void>((resolve) => smtp.listen(0, "127.0.0.1", resolve));
  const dir = mkdtempSync(path.join(tmpdir(), "paseo-ambiguous-mail-")),
    file = path.join(dir, "db");
  let db = openDaemonDatabase({
    path: file,
    modules: [connectorRuntimeSchema],
    logger: pino({ level: "silent" }),
  });
  const resolve = async () => ({
    smtp: {
      host: "127.0.0.1",
      port: (smtp.address() as { port: number }).port,
      secure: false,
      ignoreTLS: true,
    },
    imap: {
      host: "127.0.0.1",
      port: fixture.port,
      secure: false,
      auth: { user: "a", pass: "b" },
      logger: false as const,
    },
    sentMailbox: "Sent",
  });
  const input = {
    ownerId: "owner",
    scopeId: "scope",
    connectorId: "mail",
    operationId: "ambiguous",
    from: "a@example.com",
    to: ["b@example.com"],
    subject: "Test",
    text: "Body",
  };
  try {
    const first = await new MailSendService({ db, authorize: () => true, resolve }).send(input);
    expect(first.status).toBe("accepted");
    expect(first.sentCopy).toBe("unknown");
    db.close();
    db = openDaemonDatabase({
      path: file,
      modules: [connectorRuntimeSchema],
      logger: pino({ level: "silent" }),
    });
    const second = await new MailSendService({ db, authorize: () => true, resolve }).send(input);
    expect(second.sentCopy).toBe("unknown");
    expect(deliveries).toBe(1);
    expect(fixture.appendCount()).toBe(1);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
    sockets.forEach((socket) => socket.destroy());
    await new Promise<void>((done) => smtp.close(() => done()));
    await fixture.close();
  }
});

test("real SMTP DATA acceptance is recorded before Sent append; retries never resend", async () => {
  const fixture = await imapFixture(),
    received: string[] = [];
  const sockets = new Set<Socket>();
  const smtp = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.write("220 local SMTP fixture\r\n");
    let input = "",
      inData = false;
    socket.on("data", (data) => {
      input += data.toString();
      while (input.includes("\r\n")) {
        const index = input.indexOf("\r\n"),
          line = input.slice(0, index);
        input = input.slice(index + 2);
        if (inData) {
          if (line === ".") {
            inData = false;
            socket.write("250 accepted\r\n");
          } else received.push(line);
        } else if (line.startsWith("EHLO")) socket.write("250-local\r\n250 8BITMIME\r\n");
        else if (line === "DATA") {
          inData = true;
          socket.write("354 send data\r\n");
        } else if (line === "QUIT") socket.end("221 bye\r\n");
        else socket.write("250 ok\r\n");
      }
    });
  });
  await new Promise<void>((resolve) => smtp.listen(0, "127.0.0.1", resolve));
  const directory = mkdtempSync(path.join(tmpdir(), "paseo-mail-send-")),
    db = openDaemonDatabase({
      path: path.join(directory, "db"),
      modules: [connectorRuntimeSchema],
      logger: pino({ level: "silent" }),
    });
  let allowed = true;
  const service = new MailSendService({
    db,
    authorize: () => allowed,
    resolve: async () => ({
      smtp: {
        host: "127.0.0.1",
        port: (smtp.address() as { port: number }).port,
        secure: false,
        ignoreTLS: true,
      },
      imap: {
        host: "127.0.0.1",
        port: fixture.port,
        secure: false,
        auth: { user: "alice", pass: "test" },
        logger: false,
      },
      sentMailbox: "Sent",
    }),
  });
  const input = {
    ownerId: "owner",
    scopeId: "scope",
    connectorId: "mail",
    operationId: "send-1",
    from: "alice@example.com",
    to: ["bob@example.com"],
    subject: "Review",
    text: "MIME send body",
  };
  try {
    const receipt = await service.send(input);
    expect(receipt.status).toBe("sent");
    expect(receipt.sentCopy).toBe("appended");
    expect(fixture.appended()).toBe(true);
    expect(received.join("\n")).toContain("MIME send body");
    const count = received.length;
    expect(await service.send(input)).toEqual(receipt);
    expect(received).toHaveLength(count);
    allowed = false;
    await expect(service.send({ ...input, operationId: "send-2" })).rejects.toThrow(/revoked/);
  } finally {
    db.close();
    rmSync(directory, { recursive: true, force: true });
    sockets.forEach((socket) => socket.destroy());
    await new Promise<void>((resolve) => smtp.close(() => resolve()));
    await fixture.close();
  }
});

test.each(["drop", "reject"] as const)(
  "SMTP %s after DATA is persisted and never automatically resends",
  async (outcome) => {
    let deliveries = 0;
    const sockets = new Set<Socket>();
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
      socket.write("220 local\r\n");
      let input = "",
        body = false;
      socket.on("data", (chunk) => {
        input += chunk.toString();
        while (input.includes("\r\n")) {
          const end = input.indexOf("\r\n"),
            line = input.slice(0, end);
          input = input.slice(end + 2);
          if (body) {
            if (line === ".") {
              deliveries++;
              body = false;
              if (outcome === "drop") socket.destroy();
              else socket.write("550 refused\r\n");
            }
          } else if (line.startsWith("EHLO")) socket.write("250 local\r\n");
          else if (line === "DATA") {
            body = true;
            socket.write("354 body\r\n");
          } else socket.write("250 OK\r\n");
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const dir = mkdtempSync(path.join(tmpdir(), "paseo-smtp-outcome-")),
      db = openDaemonDatabase({
        path: path.join(dir, "db"),
        modules: [connectorRuntimeSchema],
        logger: pino({ level: "silent" }),
      });
    const resolve = async () => ({
      smtp: {
        host: "127.0.0.1",
        port: (server.address() as { port: number }).port,
        secure: false,
        ignoreTLS: true,
      },
      imap: { host: "unused", auth: { user: "a", pass: "b" } },
      sentMailbox: null,
    });
    const input = {
      ownerId: "o",
      scopeId: "s",
      connectorId: "mail",
      operationId: "outcome",
      from: "a@example.com",
      to: ["b@example.com"],
      subject: "Test",
      text: "Body",
    };
    try {
      const first = await new MailSendService({ db, authorize: () => true, resolve }).send(input);
      expect(first.status).toBe(outcome === "drop" ? "unknown" : "rejected");
      expect(await new MailSendService({ db, authorize: () => true, resolve }).send(input)).toEqual(
        first,
      );
      expect(deliveries).toBe(1);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
      sockets.forEach((socket) => socket.destroy());
      await new Promise<void>((done) => server.close(() => done()));
    }
  },
);
