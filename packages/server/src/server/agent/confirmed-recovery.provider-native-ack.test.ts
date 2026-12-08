import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as tick } from "node:timers/promises";
import pino from "pino";
import { createOpencodeClient } from "@opencode-ai/sdk/v2/client";
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { expect, it, onTestFinished } from "vitest";
import { AgentManager } from "./agent-manager.js";
import type { AgentStreamEvent } from "./agent-sdk-types.js";
import { ClaudeAgentClient } from "./providers/claude/agent.js";
import { OpenCodeAgentClient } from "./providers/opencode-agent.js";
import { OpenCodeServerManager } from "./providers/opencode/server-manager.js";
import { createAgentInvocationAccounting } from "../usage/agent-invocation-accounting.js";

const originalInput = "Original recovery input\n retain whitespace ";
const originalOptions = {
  outputSchema: { type: "object", properties: { value: { type: "string" } } },
  invocationAttribution: { userId: "ack-user", chatId: "ack-chat", botId: "ack-bot" },
};
async function drain() {
  for (let i = 0; i < 20; i++) await tick();
}
async function eventually(check: () => void) {
  for (let i = 0; i < 200; i++) {
    try {
      check();
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
  check();
}

async function fixture(provider: "claude" | "opencode") {
  const home = await mkdtemp(join(tmpdir(), `paseo-r2a-provider-ack-${provider}-`));
  console.log(JSON.stringify({ evidenceHome: home, provider }));
  const logger = pino(
    { level: "debug" },
    pino.destination({ dest: join(home, "manager.log"), sync: true }),
  );
  const prompts: Array<Record<string, unknown>> = [];
  const replies: unknown[] = [];
  const calls: unknown[] = [];
  const consumers: Promise<void>[] = [];
  let send!: (message: unknown) => void;
  let closeTransport = async () => {};
  let client: ClaudeAgentClient | OpenCodeAgentClient;
  if (provider === "claude") {
    const configDir = join(home, "isolated-claude-settings");
    await mkdir(configDir, { mode: 0o700 });
    client = new ClaudeAgentClient({
      logger,
      configDir,
      resolveBinary: async () => "/fixture/claude",
      resolveVersion: async () => "2.1.126",
      queryFactory: ({ prompt }: { prompt: AsyncIterable<SDKUserMessage> }) => {
        consumers.push(
          (async () => {
            for await (const value of prompt)
              prompts.push(structuredClone(value) as unknown as Record<string, unknown>);
          })(),
        );
        const queue: unknown[] = [];
        let waiter: ((value: IteratorResult<unknown>) => void) | undefined;
        let closed = false;
        send = (message) => {
          replies.push(structuredClone(message));
          if (waiter) {
            const callback = waiter;
            waiter = undefined;
            callback({ done: false, value: message });
          } else queue.push(message);
        };
        const end = () => {
          closed = true;
          const callback = waiter;
          waiter = undefined;
          callback?.({ done: true, value: undefined });
        };
        return {
          [Symbol.asyncIterator]() {
            return this;
          },
          async next() {
            if (queue.length) return { done: false, value: queue.shift() };
            if (closed) return { done: true, value: undefined };
            return new Promise<IteratorResult<unknown>>((resolve) => {
              waiter = resolve;
            });
          },
          close: end,
          return: async () => {
            end();
            return { done: true, value: undefined };
          },
          interrupt: async () => {
            calls.push({ method: "interrupt" });
          },
          supportedModels: async () => [],
          supportedCommands: async () => [],
          setPermissionMode: async () => {},
          setModel: async (value: unknown) => {
            calls.push({ method: "setModel", value });
          },
          applyFlagSettings: async () => {},
        };
      },
    });
  } else {
    const streams: ServerResponse[] = [];
    const server = createServer(async (request, response) => {
      const path = new URL(request.url!, "http://localhost").pathname;
      const json = (data: unknown) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(data));
      };
      if (path === "/global/event") {
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.flushHeaders();
        streams.push(response);
        response.on("close", () => {
          const index = streams.indexOf(response);
          if (index >= 0) streams.splice(index, 1);
        });
        response.write(
          `data: ${JSON.stringify({ directory: home, payload: { type: "server.connected", properties: {} } })}\n\n`,
        );
        return;
      }
      if (request.method === "POST" && path.endsWith("/prompt_async")) {
        let body = "";
        for await (const chunk of request) body += chunk;
        prompts.push(JSON.parse(body));
        return json({});
      }
      if (path.endsWith("/abort")) {
        calls.push({ method: "abort" });
        send({
          type: "session.status",
          properties: { sessionID: "native", status: { type: "idle" } },
        });
        return json(true);
      }
      if (path === "/provider")
        return json({
          connected: ["test"],
          default: { test: "original" },
          all: [
            {
              id: "test",
              name: "Test",
              source: "api",
              models: {
                original: {
                  id: "original",
                  name: "Original",
                  limit: { context: 100000, output: 1000 },
                },
                alt: { id: "alt", name: "Alternative", limit: { context: 100000, output: 1000 } },
              },
            },
          ],
        });
      if (path === "/session/status") return json({});
      if (path.endsWith("/message")) return json([]);
      if (path === "/session" || path === "/session/native")
        return json({ id: "native", directory: home });
      if (path === "/agent" || path === "/command") return json([]);
      return json({});
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    send = (message) => {
      replies.push(structuredClone(message));
      for (const stream of streams)
        stream.write(`data: ${JSON.stringify({ directory: home, payload: message })}\n\n`);
    };
    const port = (server.address() as { port: number }).port;
    const serverManager = new OpenCodeServerManager({
      logger,
      portAllocator: async () => port,
      resolveCommandPrefix: async () => ({ command: "opencode", args: [] }),
      resolveHomeDir: () => home,
      spawnServerProcess: () => {
        const child = Object.assign(new EventEmitter(), {
          stdout: new EventEmitter(),
          stderr: new EventEmitter(),
          pid: 42002,
          exitCode: null,
          signalCode: null,
        });
        queueMicrotask(() => child.stdout.emit("data", Buffer.from("listening on test server\n")));
        return child as unknown as ChildProcess;
      },
      terminateProcess: async (child) => {
        child.emit("exit", 0, null);
        return "terminated";
      },
    });
    client = new OpenCodeAgentClient(
      logger,
      { command: { mode: "replace", argv: [process.execPath] } },
      {
        serverManager,
        resolveHomeDir: () => home,
        createClient: ({ baseUrl, directory }) => createOpencodeClient({ baseUrl, directory }),
      },
    );
    closeTransport = async () => {
      await serverManager.shutdown();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    };
  }
  const accounting = createAgentInvocationAccounting(home, logger);
  const manager = new AgentManager({
    paseoHome: home,
    logger,
    clients: { [provider]: client },
    paseoToolsEnabled: false,
    invocationAccounting: accounting.accounting,
    agentStreamCoalesceWindowMs: 0,
    confirmedRecovery: { nativeAckTimeoutMs: 100 },
  });
  accounting.attach(manager);
  const events: AgentStreamEvent[] = [];
  const detach = manager.subscribe(
    (event) => {
      if (event.type === "agent_stream") events.push(structuredClone(event.event));
    },
    { replayState: false },
  );
  const agent = await manager.createAgent(
    {
      provider,
      cwd: home,
      model: provider === "claude" ? "opus" : "test/original",
    },
    undefined,
    { workspaceId: "ack-workspace" },
  );
  const stream = manager.streamAgent(agent.id, originalInput, originalOptions);
  const started = await stream.next();
  expect(started.value?.type).toBe("turn_started");
  await eventually(() => expect(prompts).toHaveLength(1));
  onTestFinished(async () => {
    detach();
    manager.prepareForShutdown();
    await agent.session!.close();
    await manager.closeAgent(agent.id);
    await stream.return(undefined);
    await manager.flushForShutdown();
    await accounting.stop();
    await closeTransport();
    await Promise.all(consumers);
    await writeFile(
      join(home, "protocol.json"),
      JSON.stringify({ prompts, replies, calls, events }, null, 2),
    );
    await writeFile(join(home, "cleanup.json"), JSON.stringify({ closed: true }));
    logger.flush();
  });
  const reply = (requestIndex: number, extras: Record<string, unknown> = {}) => {
    if (provider === "claude")
      return {
        type: "assistant",
        uuid: randomUUID(),
        session_id: "native",
        parent_tool_use_id: null,
        user_message_uuid: prompts[requestIndex]!.uuid,
        message: {
          id: randomUUID(),
          role: "assistant",
          content: [{ type: "text", text: "Controlled reply" }],
        },
        ...extras,
      };
    return {
      type: "message.updated",
      properties: {
        info: {
          id: randomUUID(),
          sessionID: "native",
          role: "assistant",
          parentID: prompts[requestIndex]!.messageID,
          ...extras,
        },
      },
    };
  };
  send(
    reply(
      0,
      provider === "claude"
        ? { error: "overloaded" }
        : {
            error: {
              name: "APIError",
              data: { message: "opaque", statusCode: 429, isRetryable: true },
            },
          },
    ),
  );
  await drain();
  const actions = await manager.listAgentRecoveryActions(agent.id);
  const action = actions.find((value) => value.kind === "fixed")!;
  expect(action).toBeDefined();
  return {
    home,
    provider,
    manager,
    agent,
    prompts,
    replies,
    calls,
    events,
    action,
    send,
    reply,
    drain,
  };
}

it.each(["claude", "opencode"] as const)(
  "%s public recovery rejects submission without a native reply",
  async (provider) => {
    const f = await fixture(provider);
    const receipt = await f.manager.confirmAgentRecoveryAction(f.agent.id, f.action.actionId);
    await drain();
    expect(f.prompts).toHaveLength(2);
    const result = {
      receipt,
      policy: f.manager.getAgentRecoveryPolicy(f.agent.id),
      config: f.manager.getAgent(f.agent.id)!.config,
      events: f.events,
      physicalRecovery: JSON.parse(
        await readFile(join(f.home, "runtime", "confirmed-recovery.json"), "utf8"),
      ),
    };
    await writeFile(join(f.home, "public-result.json"), JSON.stringify(result, null, 2));
    expect(receipt?.status, "No raw response exists for the second submitted request").toBe(
      "unknown",
    );
    expect(receipt).not.toHaveProperty("nativeTurnId");
    expect(f.events.filter((event) => event.type === "turn_started")).toHaveLength(1);
    expect(result.policy).toMatchObject({ source: "config", revision: 0 });
    expect(result.config.model).toBe(provider === "claude" ? "opus" : "test/original");
  },
);

it.each(["claude", "opencode"] as const)(
  "%s public recovery accepts only a fresh request-owned raw reply",
  async (provider) => {
    const f = await fixture(provider);
    const pending = f.manager.confirmAgentRecoveryAction(f.agent.id, f.action.actionId);
    await eventually(() => expect(f.prompts).toHaveLength(2));
    expect(f.events.filter((event) => event.type === "turn_started")).toHaveLength(1);
    f.send(f.reply(1));
    const receipt = await pending;
    await drain();
    expect(receipt).toMatchObject({ status: "accepted" });
    expect(f.events.filter((event) => event.type === "turn_started")).toHaveLength(2);
    expect(f.manager.getAgentRecoveryPolicy(f.agent.id)).toMatchObject({
      source: "recovery-fixed",
      revision: 1,
      modelId: f.action.modelId,
    });
    if (provider === "claude") expect(f.prompts[1]!.message).toEqual(f.prompts[0]!.message);
    else {
      expect(f.prompts[1]!.parts).toEqual(f.prompts[0]!.parts);
      expect(f.prompts[1]!.format).toEqual(f.prompts[0]!.format);
    }
    await writeFile(
      join(f.home, "public-result.json"),
      JSON.stringify({ receipt, policy: f.manager.getAgentRecoveryPolicy(f.agent.id) }, null, 2),
    );
  },
);

for (const invalid of [
  "foreign",
  "missing-join",
  "padded",
  "replayed",
  "foreign-donation",
] as const) {
  it.each(["claude", "opencode"] as const)(
    `%s public recovery rejects ${invalid} raw reply`,
    async (provider) => {
      const f = await fixture(provider);
      const pending = f.manager.confirmAgentRecoveryAction(f.agent.id, f.action.actionId);
      await eventually(() => expect(f.prompts).toHaveLength(2));
      const old = f.replies[0] as { uuid: string; properties: { info: { id: string } } };
      const previousId = provider === "claude" ? old.uuid : old.properties.info.id;
      const id = invalid === "replayed" ? previousId : randomUUID();
      const extras =
        provider === "claude"
          ? {
              uuid: invalid === "padded" ? ` ${id} ` : id,
              ...(invalid === "foreign" || invalid === "foreign-donation"
                ? { user_message_uuid: randomUUID() }
                : {}),
              ...(invalid === "missing-join" ? { user_message_uuid: undefined } : {}),
            }
          : {
              id: invalid === "padded" ? ` ${id} ` : id,
              ...(invalid === "foreign" || invalid === "foreign-donation"
                ? { parentID: randomUUID() }
                : {}),
              ...(invalid === "missing-join" ? { parentID: undefined } : {}),
            };
      f.send(f.reply(1, extras));
      await drain();
      if (invalid === "foreign-donation")
        f.send(f.reply(1, provider === "claude" ? { uuid: id } : { id }));
      const receipt = await pending;
      expect(receipt?.status).toBe("unknown");
      expect(receipt).not.toHaveProperty("nativeTurnId");
      expect(f.events.filter((event) => event.type === "turn_started")).toHaveLength(1);
      expect(f.manager.getAgentRecoveryPolicy(f.agent.id)).toMatchObject({
        source: "config",
        revision: 0,
      });
      await writeFile(join(f.home, "public-result.json"), JSON.stringify({ receipt }, null, 2));
    },
  );
}

it.each(["claude", "opencode"] as const)(
  "%s public cancel wins during raw acknowledgement wait and late proof",
  async (provider) => {
    const f = await fixture(provider);
    const pending = f.manager.confirmAgentRecoveryAction(f.agent.id, f.action.actionId);
    await eventually(() => expect(f.prompts).toHaveLength(2));
    const canceled = f.manager.cancelAgentRun(f.agent.id);
    const receipt = await pending;
    await canceled;
    f.send(f.reply(1));
    await drain();
    expect(receipt?.status).toBe("unknown");
    expect(receipt).not.toHaveProperty("nativeTurnId");
    expect(f.events.filter((event) => event.type === "turn_started")).toHaveLength(1);
    expect(f.manager.getAgentRecoveryPolicy(f.agent.id)).toMatchObject({
      source: "config",
      revision: 0,
    });
    await writeFile(join(f.home, "public-result.json"), JSON.stringify({ receipt }, null, 2));
  },
);

it.each(["claude", "opencode"] as const)(
  "%s later public model intent wins during raw acknowledgement wait",
  async (provider) => {
    const f = await fixture(provider);
    const pending = f.manager.confirmAgentRecoveryAction(f.agent.id, f.action.actionId);
    await eventually(() => expect(f.prompts).toHaveLength(2));
    const model = provider === "claude" ? "sonnet" : "test/original";
    const changed = f.manager.setAgentModel(f.agent.id, model);
    f.send(f.reply(1));
    const receipt = await pending;
    await changed;
    expect(receipt?.status).toBe("unknown");
    expect(receipt).not.toHaveProperty("nativeTurnId");
    expect(f.manager.getAgent(f.agent.id)!.config.model).toBe(model);
    expect(f.manager.getAgentRecoveryPolicy(f.agent.id).source).not.toBe("recovery-fixed");
    await writeFile(join(f.home, "public-result.json"), JSON.stringify({ receipt }, null, 2));
  },
);

it("opencode reconnect retires the submitted lease during acknowledgement wait", async () => {
  const f = await fixture("opencode");
  const pending = f.manager.confirmAgentRecoveryAction(f.agent.id, f.action.actionId);
  await eventually(() => expect(f.prompts).toHaveLength(2));
  f.send({ type: "server.connected", properties: {} });
  f.send(f.reply(1));
  const receipt = await pending;
  expect(receipt?.status).toBe("unknown");
  expect(receipt).not.toHaveProperty("nativeTurnId");
  expect(f.events.filter((event) => event.type === "turn_started")).toHaveLength(1);
  await writeFile(join(f.home, "public-result.json"), JSON.stringify({ receipt }, null, 2));
});

it("claude rejects a reused native message ID with a fresh SDK event UUID", async () => {
  const f = await fixture("claude");
  const pending = f.manager.confirmAgentRecoveryAction(f.agent.id, f.action.actionId);
  await eventually(() => expect(f.prompts).toHaveLength(2));
  const original = f.replies[0] as { message: Record<string, unknown> };
  f.send(f.reply(1, { message: original.message }));
  const receipt = await pending;
  expect(receipt?.status).toBe("unknown");
  expect(receipt).not.toHaveProperty("nativeTurnId");
  expect(f.events.filter((event) => event.type === "turn_started")).toHaveLength(1);
  await writeFile(join(f.home, "public-result.json"), JSON.stringify({ receipt }, null, 2));
});

it.each([false, true])(
  "claude first native message_start requires a live explicit join (foreign=%s)",
  async (foreign) => {
    const f = await fixture("claude");
    const pending = f.manager.confirmAgentRecoveryAction(f.agent.id, f.action.actionId);
    await eventually(() => expect(f.prompts).toHaveLength(2));
    const nativeMessage = {
      id: randomUUID(),
      type: "message",
      role: "assistant",
      content: [],
      model: "controlled",
      usage: { input_tokens: 1, output_tokens: 0 },
    };
    f.send({
      type: "stream_event",
      uuid: randomUUID(),
      session_id: "native",
      parent_tool_use_id: null,
      user_message_uuid: foreign ? randomUUID() : f.prompts[1]!.uuid,
      event: { type: "message_start", message: nativeMessage },
    });
    await drain();
    if (foreign) f.send(f.reply(1, { message: nativeMessage }));
    const receipt = await pending;
    expect(receipt?.status).toBe(foreign ? "unknown" : "accepted");
    if (foreign) expect(receipt).not.toHaveProperty("nativeTurnId");
    expect(f.events.filter((event) => event.type === "turn_started")).toHaveLength(foreign ? 1 : 2);
    await writeFile(join(f.home, "public-result.json"), JSON.stringify({ receipt }, null, 2));
  },
);

for (const boundary of ["terminal", "close", "deadline"] as const) {
  it.each(["claude", "opencode"] as const)(
    `%s ${boundary} prevents late native proof from resurrecting recovery`,
    async (provider) => {
      const f = await fixture(provider);
      const pending = f.manager.confirmAgentRecoveryAction(f.agent.id, f.action.actionId);
      await eventually(() => expect(f.prompts).toHaveLength(2));
      if (boundary === "close") await f.agent.session!.close();
      if (boundary === "terminal")
        f.send(
          provider === "claude"
            ? {
                type: "result",
                subtype: "success",
                uuid: randomUUID(),
                session_id: "native",
                user_message_uuid: f.prompts[1]!.uuid,
                result: "",
                usage: {},
                modelUsage: {},
              }
            : {
                type: "session.status",
                properties: { sessionID: "native", status: { type: "idle" } },
              },
        );
      const receipt = await pending;
      expect(f.events.filter((event) => event.type === "turn_started")).toHaveLength(1);
      if (boundary !== "close") f.send(f.reply(1));
      await drain();
      expect(receipt?.status).toBe("unknown");
      expect(receipt).not.toHaveProperty("nativeTurnId");
      // Ordinary Claude autonomous output is not a recovery foreground acceptance.
      expect(
        f.events.filter(
          (event) =>
            event.type === "turn_started" &&
            (provider !== "claude" || event.turnId?.startsWith("foreground-turn-")),
        ),
      ).toHaveLength(1);
      expect(f.manager.getAgentRecoveryPolicy(f.agent.id)).toMatchObject({
        source: "config",
        revision: 0,
      });
      await writeFile(join(f.home, "public-result.json"), JSON.stringify({ receipt }, null, 2));
    },
  );
}
