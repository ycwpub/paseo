import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { openDaemonDatabase, type DaemonDatabase } from "../database/index.js";
import { PersonalInboxService, type PersonalInboxOptions } from "./service.js";
import { personalInboxSchema } from "./schema.js";
import { sourceKey } from "./store.js";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanup.splice(0)) close();
});
const context = { ownerId: "alice", scopeId: "work" };
const source = { kind: "mail", account: "main", item: "one" };
const event = {
  source,
  version: "v1",
  changedAt: 1,
  sourceUrl: "mail://one",
  body: "review",
  attachments: [],
};
const target = { ...context, key: sourceKey(source), expectedVersion: "v1", expectedRevision: 1 };
const send = {
  ...target,
  actionId: "reply-1",
  body: "Approved",
  permissionRequestId: "original-permission",
};

function setup(options: Partial<PersonalInboxOptions> = {}) {
  const directory = mkdtempSync(path.join(tmpdir(), "paseo-inbox-external-"));
  let database: DaemonDatabase;
  const open = () => {
    database = openDaemonDatabase({
      path: path.join(directory, "inbox.db"),
      modules: [personalInboxSchema],
      logger: createTestLogger(),
    });
    return new PersonalInboxService({ database, now: () => 10, ...options });
  };
  const inbox = open();
  cleanup.push(() => {
    database.close();
    rmSync(directory, { force: true, recursive: true });
  });
  return {
    inbox,
    reopen: () => {
      database.close();
      return open();
    },
    sql: (statement: string) => database.write((sql) => sql.exec(statement)),
  };
}
async function ingest(inbox: PersonalInboxService) {
  await inbox.ingestBatch({
    ...context,
    kind: source.kind,
    account: source.account,
    expectedCursor: null,
    cursor: "1",
    events: [event],
  });
}

it("creates one durable bidirectional Todo link per scoped origin across replays and new versions", async () => {
  const keys: string[] = [];
  const fixture = setup({
    todoAdapter: {
      ensureTodo: async (input) => {
        keys.push(input.idempotencyKey);
        expect(input.source).toEqual(source);
        expect(input.sourceUrl).toBe(event.sourceUrl);
        return { todoId: "todo-1" };
      },
    },
  });
  await ingest(fixture.inbox);
  const input = { ...target, actionId: "convert" };
  const result = await fixture.inbox.convertToTodo(input);
  expect(result.status).toBe("succeeded");
  expect(await fixture.inbox.convertToTodo(input)).toEqual(result);
  const reopened = fixture.reopen();
  expect(await reopened.convertToTodo(input)).toEqual(result);
  await reopened.ingestBatch({
    ...context,
    kind: source.kind,
    account: source.account,
    expectedCursor: "1",
    cursor: "2",
    events: [{ ...event, version: "v2", changedAt: 2 }],
  });
  await reopened.convertToTodo({
    ...target,
    expectedVersion: "v2",
    expectedRevision: 2,
    actionId: "convert-again",
  });
  expect(keys).toHaveLength(1);
  expect(reopened.getTodoLink(target)).toMatchObject({ todoId: "todo-1", sourceVersion: "v1" });
  expect(reopened.todoSources({ ...context, todoId: "todo-1" })).toHaveLength(1);
  expect(reopened.todoSources({ ...context, ownerId: "bob", todoId: "todo-1" })).toEqual([]);
  await expect(reopened.convertToTodo({ ...input, title: "different" })).rejects.toMatchObject({
    code: "ACTION_CONFLICT",
  });
});

it("reconciles Todo creation after post-adapter SQLite failure with the same durable idempotency key", async () => {
  const requests: string[] = [];
  const todos = new Map<string, string>();
  const fixture = setup({
    todoAdapter: {
      ensureTodo: async (input) => {
        requests.push(input.idempotencyKey);
        if (!todos.has(input.idempotencyKey)) todos.set(input.idempotencyKey, "todo-created");
        return { todoId: todos.get(input.idempotencyKey)! };
      },
    },
  });
  await ingest(fixture.inbox);
  fixture.sql(
    "CREATE TRIGGER fail_link BEFORE INSERT ON personal_inbox_todo_links BEGIN SELECT RAISE(ABORT,'disk failure'); END;",
  );
  const input = { ...target, actionId: "convert" };
  await expect(fixture.inbox.convertToTodo(input)).rejects.toThrow("disk failure");
  expect(fixture.inbox.getOperation({ ...context, actionId: "convert" })!.status).toBe("claimed");
  fixture.sql("DROP TRIGGER fail_link;");
  const reopened = fixture.reopen();
  expect((await reopened.convertToTodo(input)).status).toBe("succeeded");
  expect(requests).toHaveLength(2);
  expect(new Set(requests).size).toBe(1);
  expect(todos.size).toBe(1);
});

it("Todo adapter failures leave a retryable claim and cannot turn an unrelated link into Done", async () => {
  let calls = 0;
  const fixture = setup({
    todoAdapter: {
      ensureTodo: async () => {
        if (++calls === 1) throw new Error("offline");
        return { todoId: "todo-1" };
      },
    },
  });
  await ingest(fixture.inbox);
  const input = { ...target, actionId: "convert" };
  expect((await fixture.inbox.convertToTodo(input)).status).toBe("failed");
  const reopened = fixture.reopen();
  expect((await reopened.convertToTodo(input)).status).toBe("succeeded");
  expect(reopened.get(target)!.done).toBeNull();
});

it("reply and forward require original permission, never claim denied or stale requests", async () => {
  let allowed = false;
  let calls = 0;
  const fixture = setup({
    deliveryAdapter: {
      authorize: async (input) => {
        expect(input.permissionRequestId).toBe("original-permission");
        return allowed;
      },
      send: async () => {
        calls++;
        return { status: "succeeded", externalId: "sent" };
      },
    },
  });
  await ingest(fixture.inbox);
  await expect(fixture.inbox.reply(send)).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  expect(fixture.inbox.getOperation(send)).toBeNull();
  allowed = true;
  await expect(fixture.inbox.forward({ ...send, actionId: "forward" })).rejects.toMatchObject({
    code: "DESTINATION_REQUIRED",
  });
  await expect(fixture.inbox.reply({ ...send, expectedRevision: 2 })).rejects.toMatchObject({
    code: "STALE_REVISION",
  });
  expect(
    (await fixture.inbox.forward({ ...send, actionId: "forward", destination: "recipient" }))
      .status,
  ).toBe("succeeded");
  expect(calls).toBe(1);
});

it("revalidates revisions after asynchronous original permission checks", async () => {
  let inbox: PersonalInboxService;
  const fixture = setup({
    deliveryAdapter: {
      authorize: async () => {
        inbox.updateItem({ ...target, muted: true });
        return true;
      },
      send: async () => {
        throw new Error("must not send");
      },
    },
  });
  inbox = fixture.inbox;
  await ingest(inbox);
  await expect(inbox.reply(send)).rejects.toMatchObject({ code: "STALE_REVISION" });
  expect(inbox.getOperation(send)).toBeNull();
});

it("a durable reply claim prevents concurrent and reopened resend, and rejects action reuse", async () => {
  let complete!: (result: { status: "succeeded"; externalId: string }) => void;
  let calls = 0;
  const fixture = setup({
    deliveryAdapter: {
      authorize: async () => true,
      send: async (input) => {
        calls++;
        expect(fixture.inbox.getOperation(send)!.status).toBe("claimed");
        expect(input.item.source).toEqual(source);
        return new Promise((resolve) => {
          complete = resolve;
        });
      },
    },
  });
  await ingest(fixture.inbox);
  const first = fixture.inbox.reply(send);
  await Promise.resolve();
  expect((await fixture.inbox.reply(send)).status).toBe("claimed");
  complete({ status: "succeeded", externalId: "sent-1" });
  const result = await first;
  const reopened = fixture.reopen();
  expect(await reopened.reply(send)).toEqual(result);
  await expect(reopened.reply({ ...send, body: "different" })).rejects.toMatchObject({
    code: "ACTION_CONFLICT",
  });
  expect(calls).toBe(1);
});

it("unknown delivery results remain durable and are not resent even under another action ID", async () => {
  let calls = 0;
  const fixture = setup({
    deliveryAdapter: {
      authorize: async () => true,
      send: async () => {
        calls++;
        throw new Error("connection lost after send");
      },
    },
  });
  await ingest(fixture.inbox);
  expect((await fixture.inbox.reply(send)).status).toBe("unknown");
  const reopened = fixture.reopen();
  expect((await reopened.reply(send)).status).toBe("unknown");
  await expect(reopened.reply({ ...send, actionId: "another" })).rejects.toMatchObject({
    code: "DELIVERY_UNRESOLVED",
  });
  expect(calls).toBe(1);
});

it("SQLite failure after sending keeps the claim durable and never invokes send again", async () => {
  let calls = 0;
  const fixture = setup({
    deliveryAdapter: {
      authorize: async () => true,
      send: async () => {
        calls++;
        return { status: "succeeded", externalId: "sent-1" };
      },
    },
  });
  await ingest(fixture.inbox);
  fixture.sql(
    "CREATE TRIGGER fail_result BEFORE UPDATE ON personal_inbox_external_operations BEGIN SELECT RAISE(ABORT,'disk failure'); END;",
  );
  await expect(fixture.inbox.reply(send)).rejects.toThrow("disk failure");
  fixture.sql("DROP TRIGGER fail_result;");
  expect((await fixture.reopen().reply(send)).status).toBe("claimed");
  expect(calls).toBe(1);
});

it("retries only explicitly known non-delivery, with a fresh original permission check", async () => {
  let calls = 0;
  let allowed = true;
  const fixture = setup({
    deliveryAdapter: {
      authorize: async () => allowed,
      send: async () =>
        ++calls === 1
          ? { status: "failed", error: "provider refused before sending" }
          : { status: "succeeded", externalId: "sent" },
    },
  });
  await ingest(fixture.inbox);
  expect((await fixture.inbox.reply(send)).status).toBe("failed");
  const reopened = fixture.reopen();
  allowed = false;
  await expect(reopened.reply(send)).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  allowed = true;
  expect((await reopened.reply(send)).status).toBe("succeeded");
  expect(calls).toBe(2);
});

it("resolves uncertain sends only through a read-only adapter receipt lookup, never resend", async () => {
  let calls = 0;
  let resolved = false;
  const fixture = setup({
    deliveryAdapter: {
      authorize: async () => true,
      send: async () => {
        calls++;
        return { status: "unknown", error: "timeout" };
      },
      reconcile: async (input) => {
        expect(input.operation.actionId).toBe(send.actionId);
        expect(input.source).toEqual(source);
        return resolved ? { status: "succeeded", externalId: "found-remotely" } : null;
      },
    },
  });
  await ingest(fixture.inbox);
  await fixture.inbox.reply(send);
  expect((await fixture.inbox.reconcileDelivery(send)).status).toBe("unknown");
  resolved = true;
  expect((await fixture.inbox.reconcileDelivery(send)).externalId).toBe("found-remotely");
  expect((await fixture.reopen().reply(send)).status).toBe("succeeded");
  expect(calls).toBe(1);
});

it("concurrent Todo recovery cannot overwrite a successful result with a late failure", async () => {
  let rejectFirst!: (error: Error) => void;
  let calls = 0;
  const fixture = setup({
    todoAdapter: {
      ensureTodo: async () => {
        if (++calls === 1)
          return new Promise((_, reject) => {
            rejectFirst = reject;
          });
        return { todoId: "todo-1" };
      },
    },
  });
  await ingest(fixture.inbox);
  const input = { ...target, actionId: "convert" };
  const first = fixture.inbox.convertToTodo(input);
  expect((await fixture.inbox.convertToTodo(input)).status).toBe("succeeded");
  rejectFirst(new Error("late network failure"));
  expect((await first).status).toBe("succeeded");
  expect(fixture.inbox.getOperation(input)!.status).toBe("succeeded");
});

it("a Todo retry that finds a completed origin link clears its previous failure", async () => {
  let calls = 0;
  const fixture = setup({
    todoAdapter: {
      ensureTodo: async () => {
        if (++calls === 1) throw new Error("offline");
        return { todoId: "todo-1" };
      },
    },
  });
  await ingest(fixture.inbox);
  const input = { ...target, actionId: "first" };
  expect((await fixture.inbox.convertToTodo(input)).status).toBe("failed");
  await fixture.inbox.convertToTodo({ ...input, actionId: "second" });
  const recovered = await fixture.inbox.convertToTodo(input);
  expect(recovered.status).toBe("succeeded");
  expect(recovered.error).toBeUndefined();
  expect(calls).toBe(2);
});
