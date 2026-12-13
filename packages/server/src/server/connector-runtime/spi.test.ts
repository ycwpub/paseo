import { expect, test } from "vitest";
import { ConnectorService } from "./connector-service.js";

const identity = { ownerId: "owner", scopeId: "scope", connectorId: "port" };
test("declared capabilities reject missing implementations and unsupported calls", async () => {
  const service = new ConnectorService({ inbox: {} as never, authorize: () => true });
  const adapter = {
    id: "port",
    kind: "lark",
    account: "me",
    readPage: async () => ({ events: [], cursor: "1", hasMore: false }),
  };
  expect(() =>
    service.register({ ...identity, adapter: { ...adapter, capabilities: ["read", "search"] } }),
  ).toThrow(/search/);
  service.register({ ...identity, adapter: { ...adapter, capabilities: ["read"] } });
  await expect(
    service.call({ ...identity, operation: "search", args: { query: "x" } }),
  ).rejects.toThrow(/unsupported/i);
});

test("capability calls fence revocation and actions require the parent approval gate", async () => {
  let authorized = true,
    calls = 0;
  const service = new ConnectorService({
    inbox: {} as never,
    authorize: () => authorized,
    approveAction: async () => false,
  });
  service.register({
    ...identity,
    adapter: {
      id: "port",
      kind: "lark",
      account: "me",
      capabilities: ["read", "actions"],
      readPage: async () => ({ events: [], cursor: "1", hasMore: false }),
      actions: {
        describe: async () => ({ name: "send", visible: "chat", text: "body" }),
        execute: async () => {
          calls++;
          return { status: "sent" };
        },
      },
    },
  });
  await expect(
    service.call({
      ...identity,
      operation: "actions",
      args: { name: "send" },
      operationId: "once",
    }),
  ).rejects.toThrow(/approval/i);
  expect(calls).toBe(0);
  authorized = false;
  await expect(
    service.call({
      ...identity,
      operation: "actions",
      args: { name: "send" },
      operationId: "once",
    }),
  ).rejects.toThrow(/revoked/i);
});

test("actions execute only after approval and asynchronous reads cannot return revoked data", async () => {
  let allowed = true,
    executed = "",
    approval: unknown;
  const service = new ConnectorService({
    inbox: {} as never,
    authorize: () => allowed,
    approveAction: async (request) => {
      approval = request.description;
      return true;
    },
  });
  service.register({
    ...identity,
    adapter: {
      id: "port",
      kind: "lark",
      account: "me",
      capabilities: ["read", "actions", "search"],
      readPage: async () => ({ events: [], cursor: "1", hasMore: false }),
      search: async () => {
        allowed = false;
        return { private: "cannot escape" };
      },
      actions: {
        describe: async () => ({ name: "send", visible: "chat", text: "body" }),
        execute: async (_args, operationId) => {
          executed = operationId;
          return { status: "sent", messageId: "original-id" };
        },
      },
    },
  });
  expect(
    await service.call({
      ...identity,
      operation: "actions",
      args: { name: "send" },
      operationId: "durable-parent-id",
    }),
  ).toMatchObject({ messageId: "original-id" });
  expect(executed).toBe("durable-parent-id");
  expect(approval).toEqual({ name: "send", visible: "chat", text: "body" });
  await expect(
    service.call({ ...identity, operation: "search", args: { query: "x" } }),
  ).rejects.toThrow(/revoked/);
});

test("declared non-read connectors cannot synchronize", async () => {
  const service = new ConnectorService({ inbox: {} as never, authorize: () => true });
  service.register({
    ...identity,
    adapter: {
      id: "port",
      kind: "lark",
      account: "me",
      capabilities: [],
      readPage: async () => {
        throw new Error("read must not be invoked");
      },
    },
  });
  await expect(service.sync(identity)).rejects.toThrow(/Unsupported.*read/);
});
