import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, test } from "vitest";
import { readIMessagePage, decodeIMessageBody } from "./imessage-reader.js";
import { createIMessageConnector } from "./imessage-connector.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

function archived(text: string): Buffer {
  const bytes = Buffer.from(text);
  return Buffer.concat([
    Buffer.from("\x04\x0bstreamtyped"),
    Buffer.from("\x08NSString"),
    Buffer.from([0, 0x84, 1, 43, bytes.length]),
    bytes,
  ]);
}

test("reads the NSString content of an attributedBody and rejects damaged archives", () => {
  expect(decodeIMessageBody(archived("来自手机的消息"))).toBe("来自手机的消息");
  expect(() => decodeIMessageBody(Buffer.from("invalid"))).toThrow("typedstream");
  expect(() => decodeIMessageBody(archived("hello").subarray(0, -1))).toThrow("length");
});

test("reads bounded change pages without writing to the source and includes old-message edits", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-imessage-reader-"));
  directories.push(directory);
  const databasePath = path.join(directory, "chat.db");
  const database = new DatabaseSync(databasePath);
  database.exec(`CREATE TABLE message (guid TEXT, text TEXT, attributedBody BLOB, date INTEGER,
    date_edited INTEGER, date_retracted INTEGER, is_from_me INTEGER, handle_id INTEGER,
    associated_message_type INTEGER, thread_originator_guid TEXT);
    CREATE TABLE chat (guid TEXT, display_name TEXT);
    CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER);
    CREATE TABLE handle (id TEXT);
    CREATE TABLE attachment (filename TEXT, mime_type TEXT, transfer_name TEXT, total_bytes INTEGER);
    CREATE TABLE message_attachment_join (message_id INTEGER, attachment_id INTEGER);
    INSERT INTO handle VALUES ('friend@example.com');
    INSERT INTO chat VALUES ('chat-1', '家人');
    INSERT INTO message VALUES ('old', '修改后的消息', NULL, 1000000000, 5000000000, 0, 0, 1, 0, NULL);
    INSERT INTO message VALUES ('new', NULL, NULL, 3000000000, 0, 0, 1, 1, 0, 'old');
    INSERT INTO chat_message_join VALUES (1, 1), (1, 2);`);
  database
    .prepare("UPDATE message SET attributedBody = ? WHERE guid = 'new'")
    .run(archived("第二条消息"));
  database.close();
  const before = await readFile(databasePath);
  const first = await readIMessagePage({ databasePath, accountId: "mac-1", limit: 1 });
  expect(first.items).toHaveLength(1);
  expect(first.items[0]).toMatchObject({
    id: "new",
    accountId: "mac-1",
    body: "第二条消息",
    fromSelf: true,
    threadId: "old",
    chats: [{ id: "chat-1", name: "家人" }],
    occurredAt: "2001-01-01T00:00:03.000Z",
  });
  expect(first.hasMore).toBe(true);
  const second = await readIMessagePage({
    databasePath,
    accountId: "mac-1",
    limit: 1,
    cursor: first.cursor,
  });
  expect(second.items).toHaveLength(1);
  expect(second.items[0]).toMatchObject({
    id: "old",
    body: "修改后的消息",
    sender: "friend@example.com",
    changedAt: "2001-01-01T00:00:05.000Z",
  });
  expect(second.hasMore).toBe(false);
  const adapter = createIMessageConnector({ id: "im", databasePath, accountId: "mac-1" });
  const mapped = await adapter.readPage({ cursor: null, limit: 10 });
  expect(mapped.events[0]?.provenance).toMatchObject({
    fromSelf: true,
    threadId: "old",
    chats: ["chat-1"],
    deleted: false,
  });
  expect(await readFile(databasePath)).toEqual(before);
  await expect(
    readIMessagePage({ databasePath, accountId: "mac-1", cursor: "1); DROP TABLE message" }),
  ).rejects.toThrow("cursor");
});
