import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SQLiteDatabase } from "expo-sqlite";
import pino from "pino";
import { expect, test, vi } from "vitest";
import {
  SessionInboundMessageSchema,
  SessionOutboundMessageSchema,
} from "@getpaseo/protocol/messages";
import {
  NativeHostClaimSchema,
  type PersonaJson,
  type NativeHostTool,
} from "../../../../protocol/src/persona-rpc.js";
import { PersonaRpcClient } from "../../../../client/src/persona-rpc-client.js";
import { openDaemonDatabase } from "../database/index.js";
import { PersonaParityRuntime, personaParitySchemas } from "./runtime.js";
import {
  NativeHostRunner,
  enrollNativeHost,
} from "../../../../app/src/native-persona/host-runner.js";
import { SQLitePersonaJournal } from "../../../../app/src/native-persona/sqlite-journal.js";
import type { PersonaExecutionContext } from "../../../../app/src/native-persona/executor.js";

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), "native-host-rpc-"));
  const database = openDaemonDatabase({
    path: join(root, "daemon.db"),
    modules: personaParitySchemas,
    logger: pino({ level: "silent" }),
  });
  const journalDb = new DatabaseSync(join(root, "native.db"));
  let connected = true,
    permitted = true,
    principalId = "owner",
    dropAck = false;
  const authority = {
    get principalId() {
      return principalId;
    },
    allows: () => connected,
  };
  const runtime = new PersonaParityRuntime({
    database,
    root,
    native: { resolve: () => null, allowsScope: () => false, allowsAgent: () => permitted },
    nativeAgent: () => permitted,
  });
  // Use the production RPC client and both websocket schemas, with an isolated authenticated session.
  const rpc = new PersonaRpcClient(
    async ({ message }) => {
      const request = SessionInboundMessageSchema.parse(JSON.parse(JSON.stringify(message)));
      if (request.type !== "persona.query.request" && request.type !== "persona.mutate.request")
        throw new Error("Wrong request envelope");
      const response = SessionOutboundMessageSchema.parse(
        JSON.parse(JSON.stringify(await runtime.dispatch(request, authority))),
      );
      if (response.type !== "persona.query.response" && response.type !== "persona.mutate.response")
        throw new Error("Wrong response envelope");
      if (request.payload.operation === "receipt" && dropAck) {
        dropAck = false;
        throw new Error("ACK lost after durable receipt");
      }
      return response.payload;
    },
    () => true,
  );
  const client = { personaQuery: rpc.query.bind(rpc), personaMutate: rpc.mutate.bind(rpc) };
  const enrollment = await enrollNativeHost(
    client,
    { name: "Fixture device", platform: "ios" },
    async () => true,
  );
  const journal = new SQLitePersonaJournal(
    {
      execAsync: async (sql: string) => {
        journalDb.exec(sql);
      },
      runAsync: async (sql: string, ...args: (string | number)[]) => {
        const r = journalDb.prepare(sql).run(...args);
        return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) };
      },
      getFirstAsync: async (sql: string, ...args: (string | number)[]) =>
        journalDb.prepare(sql).get(...args) ?? null,
      getAllAsync: async (sql: string, ...args: (string | number)[]) =>
        journalDb.prepare(sql).all(...args),
    } as unknown as SQLiteDatabase,
    enrollment.ownerId,
    enrollment.deviceId,
  );
  await journal.initialize();
  const session = new AbortController();
  const errors: unknown[] = [];
  let foreground = true,
    confirmations = 0,
    executions = 0,
    context: PersonaExecutionContext | undefined;
  let wait: (() => void) | undefined;
  const adapter = {
    capabilities: async (): Promise<NativeHostTool[]> => [
      "clipboard.write",
      "maps.search",
      "health.types",
    ],
    // Physical file executor fixture proves dispatch and journaling, NOT iOS clipboard execution.
    execute: async (_call: unknown, execution: PersonaExecutionContext) => {
      executions++;
      context = execution;
      if (wait)
        await new Promise<void>((resolve) => {
          wait = resolve;
          execution.signal.addEventListener("abort", () => resolve(), { once: true });
        });
      if (execution.signal.aborted || !execution.currentAuthority())
        return {
          status: "failed" as const,
          error: { code: "unavailable" as const, message: "Lease revoked" },
        };
      await writeFile(join(root, "native-effect.txt"), execution.executionId, { flag: "wx" });
      return { status: "succeeded" as const, output: { fixture: "physical file" } };
    },
  };
  const makeRunner = () =>
    new NativeHostRunner({
      client,
      enrollment,
      name: "Fixture device",
      platform: "ios",
      adapter,
      journal,
      healthOptIn: false,
      foreground: () => foreground,
      confirm: async () => {
        confirmations++;
        return foreground;
      },
      signal: session.signal,
      onError: (error) => errors.push(error),
    });
  let runner = makeRunner();
  await runner.start();
  const enqueue = (id: string, tool: NativeHostTool = "clipboard.write") => {
    let args: PersonaJson = {};
    if (tool === "clipboard.write") args = { text: "fixture" };
    if (tool === "maps.search") args = { query: "park" };
    return client.personaMutate("native-host", "enqueue", {
      requestId: id,
      agentId: "agent",
      permissionId: "permission",
      deviceId: enrollment.deviceId,
      deadline: Date.now() + 60000,
      call: { tool, args },
    });
  };
  return {
    root,
    client,
    enrollment,
    runtime,
    database,
    journal,
    errors,
    enqueue,
    get runner() {
      return runner;
    },
    get executions() {
      return executions;
    },
    get confirmations() {
      return confirmations;
    },
    get context() {
      return context;
    },
    background() {
      foreground = false;
    },
    foreground() {
      foreground = true;
    },
    denyAgent() {
      permitted = false;
    },
    switchOwner() {
      principalId = "other";
    },
    loseAck() {
      dropAck = true;
    },
    waitForOS() {
      wait = () => {};
    },
    logout() {
      connected = false;
      session.abort();
      runtime.nativeAdmission.sweep();
    },
    async restart() {
      await runner.stop();
      runner = makeRunner();
      await runner.start();
    },
    async view(id: string) {
      return (await client.personaQuery("native-host", "get", { id })) as Record<
        string,
        PersonaJson
      >;
    },
    async close() {
      await runner.stop();
      await runtime.close();
      database.close();
      journalDb.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("typed host RPC executes one physical file effect after foreground approval and durably ACKs", async () => {
  const f = await fixture();
  try {
    const queued = (await f.enqueue("write")) as Record<string, PersonaJson>;
    NativeHostClaimSchema.parse(queued.claim);
    f.background();
    await f.runner.tick();
    expect(f.executions).toBe(0);
    expect(f.confirmations).toBe(0);
    f.foreground();
    await f.runner.tick();
    await vi.waitFor(async () => expect(await f.journal.pending()).toEqual([]));
    expect((await f.view("write")).state).toBe("succeeded");
    expect(readFileSync(join(f.root, "native-effect.txt"), "utf8")).toContain("owner/");
    expect(f.executions).toBe(1);
    expect(f.confirmations).toBe(1);
    expect(
      f.database.read((sql) =>
        sql.get<{ n: number }>("SELECT COUNT(*) n FROM persona_native_requests"),
      )?.n,
    ).toBe(1);
    await f.runner.tick();
    expect(f.executions).toBe(1);
    expect(f.errors).toEqual([]);
  } finally {
    await f.close();
  }
});

test("lost receipt ACK is replayed after reconnect without repeating the native file effect", async () => {
  const f = await fixture();
  try {
    f.loseAck();
    await f.enqueue("receipt");
    await f.runner.tick();
    await vi.waitFor(() => expect(f.errors.length).toBeGreaterThan(0));
    expect((await f.view("receipt")).state).toBe("succeeded");
    expect(await f.journal.pending()).toHaveLength(1);
    await f.restart();
    expect(await f.journal.pending()).toEqual([]);
    expect(f.executions).toBe(1);
  } finally {
    await f.close();
  }
});

test.each(["cancel", "logout", "agent revoke"])(
  "%s revokes a native OS authorization wait before its effect",
  async (reason) => {
    const f = await fixture();
    try {
      f.waitForOS();
      await f.enqueue("waiting");
      await f.runner.tick();
      await vi.waitFor(() => expect(f.context).toBeDefined());
      if (reason === "logout") f.logout();
      else {
        if (reason === "cancel")
          await f.client.personaMutate("native-host", "cancel", { id: "waiting" });
        else f.denyAgent();
        await f.runner.tick();
      }
      expect(f.context!.signal.aborted).toBe(true);
      expect(f.context!.currentAuthority()).toBe(false);
      await f.runner.whenIdle();
      if (reason !== "logout") expect(f.errors).toEqual([]);
      else expect(f.errors.length).toBeGreaterThan(0);
      expect(() => readFileSync(join(f.root, "native-effect.txt"))).toThrow();
      expect(
        f.database.read((sql) =>
          sql.get<{ value: string }>(
            "SELECT value FROM persona_native_requests WHERE id='waiting'",
          ),
        )?.value,
      ).toContain('"state":"unknown"');
    } finally {
      await f.close();
    }
  },
);

test("device token cannot change owner settings and Health or original Agent bypasses fail closed", async () => {
  const f = await fixture();
  try {
    await expect(
      f.client.personaMutate("native-host", "revoke", {
        nativeToken: f.enrollment.nativeToken,
        deviceId: f.enrollment.deviceId,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      f.client.personaMutate("personal-tasks", "createTodo", {
        nativeToken: f.enrollment.nativeToken,
        title: "bypass",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(f.enqueue("health", "health.types")).rejects.toMatchObject({ code: "FORBIDDEN" });
    f.denyAgent();
    await expect(f.enqueue("denied")).rejects.toMatchObject({ code: "FORBIDDEN" });
    f.switchOwner();
    await expect(
      f.client.personaMutate("native-host", "claim", { nativeToken: f.enrollment.nativeToken }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(f.executions).toBe(0);
  } finally {
    await f.close();
  }
});

test("owner capability revision is adopted by the live runner without re-enabling tools", async () => {
  const f = await fixture();
  try {
    await f.client.personaMutate("native-host", "setCapabilities", {
      deviceId: f.enrollment.deviceId,
      revision: 1,
      capabilities: ["clipboard.write"],
      healthOptIn: false,
    });
    await expect(f.enqueue("disabled", "maps.search")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await f.enqueue("new-revision");
    await f.runner.tick();
    await f.runner.whenIdle();
    expect(f.errors).toEqual([]);
    expect((await f.view("new-revision")).state).toBe("succeeded");
    expect(f.executions).toBe(1);
  } finally {
    await f.close();
  }
});
