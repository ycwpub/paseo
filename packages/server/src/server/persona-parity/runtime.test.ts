import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { expect, test } from "vitest";
import {
  SessionInboundMessageSchema,
  SessionOutboundMessageSchema,
} from "@getpaseo/protocol/messages";
import { openDaemonDatabase } from "../database/index.js";
import { PersonaParityRuntime, personaParitySchemas } from "./runtime.js";
import { PERSONA_OPERATIONS, type PersonaModule } from "@getpaseo/protocol/persona-rpc";

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "persona-boundary-"));
  const db = openDaemonDatabase({
    path: join(directory, "paseo.db"),
    modules: personaParitySchemas,
    logger: pino({ level: "silent" }),
  });
  const runtime = new PersonaParityRuntime({ database: db, root: directory });
  const call = async (
    module: PersonaModule,
    operation: string,
    input: unknown = {},
    lane = "query",
    principalId = "owner",
    permissions = ["daemon.read", "daemon.manage"],
  ) => {
    const request = SessionInboundMessageSchema.parse(
      JSON.parse(
        JSON.stringify({
          type: `persona.${lane}.request`,
          payload: { requestId: "boundary-1", module, operation, input },
        }),
      ),
    );
    if (request.type !== "persona.query.request" && request.type !== "persona.mutate.request")
      throw new Error("Wrong envelope");
    return SessionOutboundMessageSchema.parse(
      JSON.parse(
        JSON.stringify(
          await runtime.dispatch(request, {
            principalId,
            allows: (permission) => permissions.includes(permission),
          }),
        ),
      ),
    );
  };
  return {
    runtime,
    db,
    call,
    async close() {
      await runtime.close();
      db.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

test.each(Object.keys(PERSONA_OPERATIONS) as PersonaModule[])(
  "%s exposes storage capabilities and rejects dynamic methods",
  async (module) => {
    const f = fixture();
    try {
      expect(await f.call(module, "capabilities")).toMatchObject({
        payload: {
          result: {
            storage: true,
            nativeBridge: false,
            meshExecution: false,
            extensionExecution: false,
          },
        },
      });
      expect(await f.call(module, "__proto__")).toMatchObject({
        payload: { error: { code: "INVALID_OPERATION" } },
      });
      expect(await f.call(module, "capabilities", {}, "query", "owner", [])).toMatchObject({
        payload: { error: { code: "FORBIDDEN" } },
      });
    } finally {
      await f.close();
    }
  },
);

test("registered queries and durable mutations route to services without accepting owner/scope input", async () => {
  const f = fixture();
  try {
    for (const [module, operation] of [
      ["inbox", "list"],
      ["knowledge-archive", "listSources"],
      ["domains", "directions.list"],
      ["device-tools", "devices"],
      ["connector-runtime", "list"],
      ["personal-media", "recordings.list"],
      ["execution-mesh", "nodes"],
      ["personal-experience", "listReviews"],
    ] as const) {
      const reply = await f.call(module, operation);
      expect(reply, `${module}/${operation}`).not.toHaveProperty("payload.error");
    }
    const mutations = [
      ["personal-tasks", "createTodo", { title: "RPC task" }],
      ["knowledge-archive", "registerSource", { id: "archive-1", enabled: false }],
      [
        "domains",
        "directions.create",
        {
          id: "direction-1",
          expectedVersion: 0,
          title: "RPC direction",
          parentId: null,
          managerId: null,
        },
      ],
      [
        "personal-media",
        "recordings.create",
        {
          id: "recording-1",
          title: "RPC recording",
          kind: "note",
          startedAt: "2026-12-12T00:00:00Z",
        },
      ],
      [
        "connector-runtime",
        "configure",
        {
          connectorId: "disabled-source",
          kind: "github",
          account: "owner-account",
          settings: {},
          enabled: false,
        },
      ],
      [
        "personal-experience",
        "createCard",
        {
          conversationId: "conversation-1",
          title: "RPC card",
          kind: "live",
          values: {},
        },
      ],
      [
        "execution-mesh",
        "registerNode",
        {
          id: "node-1",
          pin: `sha256:${"a".repeat(64)}`,
          pool: "pool-1",
          platform: "linux",
          arch: "x64",
          capacity: 1,
          quota: 1,
          version: "1",
          capabilities: [],
          heartbeatAt: Date.now(),
          revoked: false,
        },
      ],
    ] as const;
    for (const [module, operation, input] of mutations) {
      expect(
        await f.call(module, operation, input, "mutate", "owner", ["daemon.read"]),
      ).toMatchObject({ payload: { error: { code: "FORBIDDEN" } } });
      const reply = await f.call(module, operation, input, "mutate");
      expect(reply, `${module}/${operation}`).not.toHaveProperty("payload.error");
      expect(
        await f.call(module, operation, { ...input, ownerId: "other" }, "mutate"),
      ).toMatchObject({ payload: { error: { code: "FORBIDDEN" } } });
      expect(
        await f.call(module, operation, { ...input, scopeId: "personal:other" }, "mutate"),
      ).toMatchObject({ payload: { error: { code: "FORBIDDEN" } } });
    }
    expect(
      await f.call("personal-media", "recordings.get", { id: "recording-1" }, "query", "other"),
    ).toHaveProperty("payload.error");
    expect(
      await f.call("knowledge-archive", "getSource", { sourceId: "archive-1" }, "query", "other"),
    ).toHaveProperty("payload.error");
    expect(
      await f.call("domains", "directions.get", { id: "direction-1" }, "query", "other"),
    ).toHaveProperty("payload.error");
    expect(await f.call("execution-mesh", "nodes", {}, "query", "other")).toMatchObject({
      payload: { result: [] },
    });
    expect(await f.call("personal-tasks", "listTodos", {}, "query", "other")).toMatchObject({
      payload: { result: [] },
    });
  } finally {
    await f.close();
  }
});

test("missing real adapters report UNAVAILABLE without dispatching effects", async () => {
  const f = fixture();
  try {
    for (const [module, operation] of [
      ["personal-tasks", "launch"],
      ["inbox", "reply"],
      ["knowledge-archive", "proposeLearning"],
      ["device-tools", "enqueue"],
      ["connector-runtime", "sendMail"],
      ["personal-media", "reviews.day"],
      ["extension-compatibility", "start"],
      ["personal-experience", "send"],
    ] as const) {
      expect(await f.call(module, operation, {}, "mutate")).toMatchObject({
        payload: { error: { code: "UNAVAILABLE" } },
      });
    }
    expect(await f.call("personal-tasks", "listRuns")).toMatchObject({
      payload: { result: [] },
    });
  } finally {
    await f.close();
  }
});

test("removed connector credentials cannot break restart or appear as an installed adapter", async () => {
  const f = fixture();
  try {
    f.db.write((sql) =>
      sql.run(
        "INSERT INTO connector_runtime_sources VALUES (?,?,?,?,?,?)",
        "owner",
        "personal:owner",
        "missing-credentials",
        "github",
        "owner-account",
        JSON.stringify({
          ownerId: "owner",
          scopeId: "personal:owner",
          connectorId: "missing-credentials",
          kind: "github",
          account: "owner-account",
          settings: {},
          enabled: true,
          revision: 1,
        }),
      ),
    );
    await expect(f.runtime.start()).resolves.toBeUndefined();
    expect(
      await f.call("connector-runtime", "sync", { connectorId: "missing-credentials" }, "mutate"),
    ).toMatchObject({ payload: { error: { code: "UNAVAILABLE" } } });
    expect(f.runtime.capabilities()).toMatchObject({ github: false });
  } finally {
    await f.close();
  }
});

test("registered envelopes, trusted ownership, read/manage, wrong operations and SQLite reopen", async () => {
  const directory = mkdtempSync(join(tmpdir(), "persona-rpc-"));
  const open = () =>
    openDaemonDatabase({
      path: join(directory, "paseo.db"),
      modules: personaParitySchemas,
      logger: pino({ level: "silent" }),
    });
  let db = open();
  let runtime = new PersonaParityRuntime({ database: db, root: directory });
  const authority = {
    principalId: "alice",
    allows: (permission: string) => permission === "daemon.read" || permission === "daemon.manage",
  };
  const call = async (
    type: "persona.query.request" | "persona.mutate.request",
    operation: string,
    input?: Record<string, unknown>,
    auth = authority,
  ) => {
    const wire = JSON.stringify({
      type,
      payload: {
        requestId: "rpc-1",
        module: "personal-tasks",
        operation,
        input,
      },
    });
    const request = SessionInboundMessageSchema.parse(JSON.parse(wire));
    if (request.type !== type) throw new Error("Unexpected envelope");
    return SessionOutboundMessageSchema.parse(
      JSON.parse(JSON.stringify(await runtime.dispatch(request, auth))),
    );
  };
  try {
    const created = await call("persona.mutate.request", "createTodo", {
      title: "Persisted",
    });
    expect(created).toMatchObject({
      type: "persona.mutate.response",
      payload: { result: { title: "Persisted", ownerId: "alice" } },
    });
    expect(
      await call("persona.mutate.request", "createTodo", {
        title: "Spoof",
        ownerId: "bob",
      }),
    ).toMatchObject({ payload: { error: { code: "FORBIDDEN" } } });
    expect(
      await call("persona.query.request", "createTodo", { title: "Wrong lane" }),
    ).toMatchObject({ payload: { error: { code: "INVALID_OPERATION" } } });
    expect(await call("persona.mutate.request", "claimRun", {})).toMatchObject({
      payload: { error: { code: "INVALID_OPERATION" } },
    });
    expect(await call("persona.query.request", "constructor", {})).toMatchObject({
      payload: { error: { code: "INVALID_OPERATION" } },
    });
    expect(
      await call(
        "persona.mutate.request",
        "createTodo",
        { title: "Denied" },
        { principalId: "alice", allows: (p) => p === "daemon.read" },
      ),
    ).toMatchObject({ payload: { error: { code: "FORBIDDEN" } } });
    expect(
      await call(
        "persona.query.request",
        "listTodos",
        {},
        { principalId: "bob", allows: () => true },
      ),
    ).toMatchObject({ payload: { result: [] } });
    await runtime.close();
    db.close();
    db = open();
    runtime = new PersonaParityRuntime({ database: db, root: directory });
    expect(await call("persona.query.request", "listTodos")).toMatchObject({
      payload: { result: [{ title: "Persisted" }] },
    });
    expect(runtime.capabilities()).toMatchObject({
      nativeBridge: false,
      taskExecution: false,
      mail: false,
    });
  } finally {
    await runtime.close();
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
