import { createServer, type Socket } from "node:net";
import { mkdtemp, rm, mkdir, writeFile, appendFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import {
  PROVIDER_CAPABILITIES,
  ProviderEventSchema,
  type ProviderEvent,
  type ProviderInput,
} from "@getpaseo/plugin/server/provider";
import contribute from "../index.server.js";
import { createHerdrProvider, type HerdrTerminal } from "./provider.js";
import { terminal } from "../shared/terminal.js";
import { PluginAgentClientRegistry } from "../../../packages/server/src/server/agent/plugin-provider.js";
import { createTestLogger } from "../../../packages/server/src/test-utils/test-logger.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

test("unsupported native kind falls back to owned pane methods with persisted launch mode", async () => {
  const h = await harness();
  h.failKind();
  await h.open();
  await waitFor(h.events, "session.ready");
  const opened = h.events.find((event) => event.type === "session.opened");
  expect(opened?.type === "session.opened" && opened.persistence?.data).toMatchObject({
    launchMode: "pane-shell",
  });
  expect(h.requests).toContainEqual(
    expect.objectContaining({
      method: "pane.send_input",
      params: { pane_id: "pane-1", text: "'codex'", keys: ["enter"] },
    }),
  );
  await h.prompt();
  await waitFor(h.events, "session.prompt_result");
  expect(h.requests).toContainEqual(
    expect.objectContaining({
      method: "pane.send_input",
      params: { pane_id: "pane-1", text: "hello", keys: ["enter"] },
    }),
  );
  expect(h.requests.some((request) => request.method === "agent.prompt")).toBe(false);
  h.agent.agent_status = "blocked";
  h.setText("Allow this command? [y/N]");
  await waitFor(h.events, "session.permission");
  const permission = h.events.find((event) => event.type === "session.permission");
  if (permission?.type !== "session.permission") throw new Error("Missing permission");
  await h.send({
    type: "session.permission",
    sessionId: "session-1",
    permissionId: permission.request.id,
    response: { behavior: "deny", selectedActionId: "no" },
  });
  await waitFor(h.events, "session.permission_resolved");
  expect(h.requests).toContainEqual(
    expect.objectContaining({
      method: "pane.send_keys",
      params: { pane_id: "pane-1", keys: ["n", "enter"] },
    }),
  );
  expect(h.requests.some((request) => request.method === "agent.send_keys")).toBe(false);
});

test("unsupported MCP policy is rejected before creating a workspace", async () => {
  const h = await harness();
  await h.open(undefined, { mcpServers: { docs: { type: "stdio", command: "docs" } } });
  await waitFor(h.events, "request.failed");
  expect(h.requests.some((request) => request.method === "workspace.create")).toBe(false);
});

async function harness(
  terminals?: Map<string, HerdrTerminal>,
  offered: readonly string[] = PROVIDER_CAPABILITIES,
) {
  const root = await mkdtemp("/private/tmp/herdr-test-");
  const socketPath = join(root, "herdr.sock");
  const sockets = new Set<Socket>();
  const subscribers = new Set<Socket>();
  const requests: { method: string; params: Record<string, unknown> }[] = [];
  const agent = {
    pane_id: "pane-1",
    workspace_id: "workspace-1",
    name: "paseo-session-1",
    agent_status: "idle",
    completion_seq: 0,
    cwd: root,
    agent: "codex",
    agent_session: undefined as { value: string } | undefined,
  };
  let text = "CLI ready";
  let promptStatus = "working";
  let protocol = 1;
  let failure: string | undefined;
  let failureCode = "native_failure";
  let failureMessage = "Native launch failed";
  let holdPrompt = false;
  let releasePrompt: (() => void) | undefined;
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => {
      sockets.delete(socket);
      subscribers.delete(socket);
    });
    socket.setEncoding("utf8");
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk;
      let index: number;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const request = JSON.parse(buffer.slice(0, index));
        buffer = buffer.slice(index + 1);
        requests.push(request);
        if (failure === request.method) {
          socket.write(
            JSON.stringify({
              id: request.id,
              error: {
                code: failureCode,
                message: failureMessage,
              },
            }) + "\n",
          );
          continue;
        }
        let result: unknown = { type: "ok" };
        switch (request.method) {
          case "ping":
            result = { type: "pong", version: "0.9.5", protocol };
            break;
          case "workspace.create":
            result = {
              type: "workspace_created",
              workspace: { workspace_id: "workspace-1" },
              root_pane: { pane_id: "pane-1" },
            };
            break;
          case "workspace.list":
            result = { workspaces: [{ workspace_id: "workspace-1", label: "paseo-session-1" }] };
            break;
          case "agent.start":
            result = { type: "agent_started", agent };
            break;
          case "agent.get":
            result = { type: "agent_info", agent };
            break;
          case "pane.get":
            result = { type: "pane_info", pane: { ...agent, title: agent.name } };
            break;
          case "pane.read":
            result = { type: "pane_read", read: { text } };
            break;
          case "pane.send_input":
            if (request.params.text === "hello") agent.agent_status = promptStatus;
            break;
          case "agent.list":
            result = { type: "agent_list", agents: [agent] };
            break;
          case "agent.prompt":
            agent.agent_status = promptStatus;
            result = { type: "agent_prompted", agent };
            break;
          case "agent.read":
            result = { type: "pane_read", read: { text } };
            break;
          case "events.subscribe":
            subscribers.add(socket);
            result = { type: "subscribed" };
            break;
        }
        const reply = () => socket.write(JSON.stringify({ id: request.id, result }) + "\n");
        if (request.method === "agent.prompt" && holdPrompt) releasePrompt = reply;
        else reply();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  cleanups.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  });
  const provider = createHerdrProvider({
    pollIntervalMs: 10,
    requestTimeoutMs: 150,
    terminals,
  });
  const launch = {
    command: "herdr",
    args: [],
    env: { HERDR_SOCKET_PATH: socketPath },
  };
  const connection = await provider.connect({
    versions: [1],
    capabilities: offered,
    launch,
  });
  cleanups.push(() => connection.close());
  const events: ProviderEvent[] = [];
  connection.onEvent((event) => {
    ProviderEventSchema.parse(event);
    events.push(event);
  });
  async function send(input: ProviderInput) {
    await connection.send(input);
  }
  const open = (
    persistence?: Extract<ProviderInput, { type: "session.open" }>["persistence"],
    extra = {},
  ) =>
    send({
      type: "session.open",
      requestId: "open",
      sessionId: "session-1",
      persistence,
      history: "replay",
      config: {
        cwd: root,
        env: { TEST_SESSION: "yes" },
        settings: {},
        mcpServers: {},
        persist: true,
        mode: "codex",
        ...extra,
      },
    });
  const prompt = () =>
    send({
      type: "session.prompt",
      sessionId: "session-1",
      prompt: {
        clientMessageId: "message-1",
        delivery: "auto",
        input: { type: "message", content: [{ type: "text", text: "hello" }] },
      },
    });
  return {
    provider,
    connection,
    launch,
    events,
    requests,
    agent,
    sockets,
    root,
    open,
    prompt,
    send,
    failKind() {
      failure = "agent.start";
      failureCode = "unsupported_agent";
    },
    blockStartup() {
      failure = "agent.start";
      failureCode = "agent_not_ready";
      failureMessage = "Agent is blocked awaiting trust";
      agent.agent_status = "blocked";
      text = "Trust this directory? [y/N]";
    },
    holdPrompt() {
      holdPrompt = true;
    },
    releasePrompt() {
      releasePrompt?.();
    },
    event(event: string, data: Record<string, unknown>) {
      for (const socket of subscribers) socket.write(JSON.stringify({ event, data }) + "\n");
    },
    setText(value: string) {
      text = value;
    },
    setPromptStatus(value: string) {
      promptStatus = value;
    },
    setProtocol(value: number) {
      protocol = value;
    },
    fail(method: string) {
      failure = method;
    },
  };
}

async function waitFor(events: ProviderEvent[], type: ProviderEvent["type"]) {
  await expect.poll(() => events.some((event) => event.type === type)).toBe(true);
}

test.each([true, false])(
  "sidecar titles and identity negotiate with newer hosts: %s",
  async (metadata) => {
    const h = await harness(
      undefined,
      PROVIDER_CAPABILITIES.filter(
        (capability) =>
          metadata || !["session.title", "session.native_identity"].includes(capability),
      ),
    );
    const dir = join(h.root, ".claude", "projects", h.root.replace(/[^a-zA-Z0-9]/g, "-"));
    await mkdir(dir, { recursive: true });
    const path = join(dir, "native-1.jsonl");
    await writeFile(path, "");
    h.agent.agent = "claude";
    h.agent.agent_session = { value: "native-1" };
    await h.open(undefined, { mode: "claude", env: { HOME: h.root } });
    await waitFor(h.events, "session.ready");
    await appendFile(path, JSON.stringify({ type: "ai-title", aiTitle: "Native title" }) + "\n");
    if (metadata) {
      await waitFor(h.events, "session.title");
      expect(h.events).toContainEqual({
        type: "session.native_identity",
        sessionId: "session-1",
        nativeSessionId: "native-1",
      });
      h.agent.agent_session = { value: "../unsafe" };
      await expect
        .poll(() =>
          h.events.some(
            (event) => event.type === "session.native_identity" && event.nativeSessionId === null,
          ),
        )
        .toBe(true);
    } else {
      await expect
        .poll(() =>
          h.events.some(
            (event) =>
              event.type === "session.notice" && event.notice.id === "herdr-transcript-title",
          ),
        )
        .toBe(true);
      expect(
        h.events.some(
          (event) => event.type === "session.title" || event.type === "session.native_identity",
        ),
      ).toBe(false);
    }
  },
);

test("pane-shell restore checks workspace ownership and avoids relaunch", async () => {
  const h = await harness();
  await h.open(
    {
      version: 1,
      data: {
        paneId: "pane-1",
        workspaceId: "workspace-1",
        kind: "traecli",
        launchMode: "pane-shell",
      },
    },
    { mode: "traecli" },
  );
  await waitFor(h.events, "session.ready");
  expect(
    h.requests.some(
      (request) => request.method === "agent.start" || request.method === "pane.send_input",
    ),
  ).toBe(false);
});

test("agent_not_ready blocked startup recovers the native agent without shell fallback", async () => {
  const h = await harness();
  h.blockStartup();
  await h.open();
  await waitFor(h.events, "session.ready");
  await waitFor(h.events, "session.permission");
  expect(
    h.requests.some(
      (request) => request.method === "pane.send_input" || request.method === "workspace.close",
    ),
  ).toBe(false);
});

test("pane-shell missing CLI fails before any assistant prompt can reach a shell", async () => {
  const h = await harness();
  h.setText("sh: traecli: command not found");
  await h.open(undefined, { mode: "traecli" });
  await waitFor(h.events, "request.failed");
  expect(h.events.some((event) => event.type === "session.ready")).toBe(false);
  expect(h.requests.filter((request) => request.method === "pane.send_input")).toHaveLength(1);
  expect(h.requests.some((request) => request.method === "workspace.close")).toBe(true);
});

test("unclassified pane-shell turns do not claim completion and stale decisions send no keys", async () => {
  const h = await harness();
  h.agent.agent_status = "unknown";
  h.setPromptStatus("unknown");
  await h.open(undefined, { mode: "traecli", env: { HOME: h.root } });
  await waitFor(h.events, "session.ready");
  await h.prompt();
  await waitFor(h.events, "session.prompt_result");
  expect(h.events.find((event) => event.type === "session.prompt_result")).toMatchObject({
    result: { type: "turn" },
  });
  h.setText("Output without known completion");
  await expect
    .poll(() =>
      h.events.filter(
        (event) => event.type === "timeline.item" || event.type === "session.runtime_failed",
      ),
    )
    .toContainEqual(
      expect.objectContaining({
        type: "timeline.item",
        item: expect.objectContaining({ type: "assistant_message" }),
      }),
    );
  expect(
    h.events.filter((event) => event.type === "session.turn" && event.state === "completed"),
  ).toEqual([]);
  h.setText("Approve this command? [y/N]");
  await waitFor(h.events, "session.permission");
  const permission = h.events.find((event) => event.type === "session.permission");
  if (permission?.type !== "session.permission") throw new Error("Missing permission");
  h.setText("Different command? [y/N]");
  await h.send({
    type: "session.permission",
    sessionId: "session-1",
    permissionId: permission.request.id,
    response: { behavior: "allow", selectedActionId: "yes" },
  });
  expect(h.requests.some((request) => request.method === "pane.send_keys")).toBe(false);
});

test("Claude structured MCP policy crosses the actual socket and shell launch", async () => {
  const h = await harness();
  h.failKind();
  h.agent.agent = "claude";
  await h.open(undefined, {
    mode: "claude",
    mcpServers: { docs: { type: "stdio", command: "docs", args: ["a'b"] } },
    toolPolicy: { preapproved: [{ kind: "mcp", server: "docs", tool: "lookup" }] },
  });
  await waitFor(h.events, "session.ready");
  const start = h.requests.find((request) => request.method === "agent.start");
  expect(start?.params.args).toContain("--strict-mcp-config");
  expect(start?.params.args).toContain("mcp__docs__lookup");
  const shell = h.requests.find((request) => request.method === "pane.send_input");
  expect(shell?.params.text).toContain("mcp__docs__lookup");
  expect(shell?.params.text).not.toMatch(/skip-permissions|bypass|yolo/);
});

test("exports a native provider registration", () => {
  let registration;
  contribute({
    handle() {},
    registerProvider(value) {
      registration = value;
    },
  });
  expect(registration).toMatchObject({
    id: "herdr",
    requiresConfiguration: true,
    command: ["herdr"],
  });
});

test("enriches real socket turns with sidecar reasoning, paired tools and usage without snapshot duplication", async () => {
  const h = await harness();
  const dir = join(h.root, ".claude", "projects", h.root.replace(/[^a-zA-Z0-9]/g, "-"));
  await mkdir(dir, { recursive: true });
  const path = join(dir, "native-1.jsonl");
  await writeFile(
    path,
    JSON.stringify({
      type: "assistant",
      message: { content: [{ type: "text", text: "old answer" }] },
    }) + "\n",
  );
  h.agent.agent = "claude";
  h.agent.agent_session = { value: "native-1" };
  await h.open(undefined, { mode: "claude", env: { HOME: h.root } });
  await waitFor(h.events, "session.ready");
  expect(h.events.filter((e) => e.type === "request.failed")).toEqual([]);
  await h.prompt();
  await waitFor(h.events, "session.prompt_result");
  await appendFile(
    path,
    JSON.stringify({
      type: "assistant",
      message: {
        id: "req-1",
        content: [
          { type: "thinking", thinking: "Reasoning" },
          { type: "tool_use", id: "t-1", name: "Read", input: { path: "file.ts" } },
          { type: "text", text: "New answer" },
        ],
        usage: { input_tokens: 12, output_tokens: 3, cache_read_input_tokens: 4 },
      },
    }) +
      "\n" +
      JSON.stringify({
        type: "user",
        message: { content: [{ type: "tool_result", tool_use_id: "t-1", content: "contents" }] },
      }) +
      "\n",
  );
  await expect.poll(() => h.events.filter((e) => e.type === "session.usage").length).toBe(1);
  expect(h.events).toContainEqual(
    expect.objectContaining({
      type: "session.metrics",
      metrics: expect.arrayContaining([
        { label: "Input tokens", value: "12" },
        { label: "Cache read tokens", value: "4" },
      ]),
    }),
  );
  const items = h.events.filter((e) => e.type === "timeline.item").map((e) => e.item);
  expect(items).toContainEqual(expect.objectContaining({ type: "reasoning", text: "Reasoning" }));
  expect(items).toContainEqual(
    expect.objectContaining({
      type: "tool_call",
      callId: "t-1",
      name: "Read",
      status: "completed",
    }),
  );
  expect(items.filter((i) => i.type === "assistant_message")).toEqual([
    expect.objectContaining({ text: "New answer" }),
  ]);
  expect(h.events).toContainEqual(
    expect.objectContaining({
      type: "session.usage",
      usage: { inputTokens: 12, outputTokens: 3, cachedInputTokens: 4 },
    }),
  );
});

test("restored sidecars replay on request but silent resumes seek to EOF", async () => {
  for (const history of ["replay", "skip"] as const) {
    const h = await harness();
    h.agent.agent = "claude";
    h.agent.agent_session = { value: "native-1" };
    const dir = join(h.root, ".claude", "projects", h.root.replace(/[^a-zA-Z0-9]/g, "-"));
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "native-1.jsonl"),
      JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "text", text: "restored answer" }] },
      }) + "\n",
    );
    await h.send({
      type: "session.open",
      sessionId: "session-1",
      requestId: "resume",
      history,
      persistence: {
        version: 1,
        data: { paneId: "pane-1", workspaceId: "workspace-1", kind: "claude" },
      },
      config: {
        cwd: h.root,
        env: { HOME: h.root },
        mode: "claude",
        settings: {},
        mcpServers: {},
        persist: true,
      },
    });
    await waitFor(h.events, "session.ready");
    expect(h.events.filter((e) => e.type === "request.failed")).toEqual([]);
    const answers = h.events.filter(
      (e) => e.type === "timeline.item" && e.item.type === "assistant_message",
    );
    expect(answers.length).toBe(history === "replay" ? 1 : 0);
  }
});

test("availability probes a real socket without launching or installing", async () => {
  const h = await harness();
  expect(await h.provider.status!({ launch: h.launch })).toEqual({
    available: true,
  });
  expect(h.requests.every((request) => request.method === "ping")).toBe(true);
  h.setProtocol(99);
  expect(await h.provider.status!({ launch: h.launch })).toMatchObject({
    available: false,
    diagnostic: expect.stringContaining("protocol"),
  });
  expect(
    await h.provider.status!({
      launch: {
        ...h.launch,
        env: { HERDR_SOCKET_PATH: "/missing/herdr.sock" },
      },
    }),
  ).toMatchObject({
    available: false,
    diagnostic: expect.stringContaining("Herdr"),
  });
});

test("opens a native CLI with effective env, model and system prompt", async () => {
  const h = await harness();
  await h.open(undefined, { model: "gpt-test", systemPrompt: "Be precise" });
  await waitFor(h.events, "session.ready");
  expect(h.requests.find((request) => request.method === "workspace.create")?.params).toMatchObject(
    {
      env: {
        TEST_SESSION: "yes",
        HERDR_SOCKET_PATH: h.launch.env.HERDR_SOCKET_PATH,
      },
    },
  );
  expect(h.requests.find((request) => request.method === "agent.start")?.params).toMatchObject({
    kind: "codex",
    pane_id: "pane-1",
    args: ["--model", "gpt-test"],
  });
  expect(h.events.find((event) => event.type === "session.opened")).toMatchObject({
    persistence: {
      version: 1,
      data: { paneId: "pane-1", workspaceId: "workspace-1" },
    },
  });
  await h.prompt();
  await waitFor(h.events, "session.prompt_result");
  expect(h.requests.find((request) => request.method === "agent.prompt")?.params.text).toBe(
    "Be precise\n\nhello",
  );
});

test("streams native terminal snapshots and completes only after working or completion advances", async () => {
  const h = await harness();
  await h.open();
  await waitFor(h.events, "session.ready");
  h.setPromptStatus("idle");
  await h.prompt();
  await waitFor(h.events, "session.prompt_result");
  await new Promise((resolve) => setTimeout(resolve, 40));
  expect(
    h.events.some((event) => event.type === "session.turn" && event.state === "completed"),
  ).toBe(false);
  h.setText("CLI ready\nhello\nActual response");
  h.agent.completion_seq++;
  await expect
    .poll(() =>
      h.events.some((event) => event.type === "session.turn" && event.state === "completed"),
    )
    .toBe(true);
  expect(
    h.events.some(
      (event) =>
        event.type === "timeline.item" &&
        event.item.type === "assistant_message" &&
        event.item.text.includes("Actual response"),
    ),
  ).toBe(true);
});

test("interrupt sends native control keys and cancels the active Paseo turn", async () => {
  const h = await harness();
  await h.open();
  await waitFor(h.events, "session.ready");
  await h.prompt();
  await waitFor(h.events, "session.prompt_result");
  await h.send({
    type: "session.interrupt",
    requestId: "interrupt",
    sessionId: "session-1",
  });
  await waitFor(h.events, "request.completed");
  expect(h.requests.find((request) => request.method === "agent.send_keys")?.params).toMatchObject({
    target: "pane-1",
    keys: ["ctrl-c"],
  });
  expect(h.events).toContainEqual(
    expect.objectContaining({ type: "session.turn", state: "canceled" }),
  );
});

test("restores a live native pane and replays honest terminal history", async () => {
  const h = await harness();
  await h.open({
    version: 1,
    data: { paneId: "pane-1", workspaceId: "workspace-1", kind: "codex" },
  });
  await waitFor(h.events, "session.ready");
  expect(h.requests.some((request) => request.method === "agent.start")).toBe(false);
  expect(h.events).toContainEqual(
    expect.objectContaining({
      type: "timeline.item",
      item: expect.objectContaining({
        type: "notification",
        message: expect.stringContaining("CLI ready"),
      }),
    }),
  );
  await h.send({ type: "sessions", requestId: "list" });
  await waitFor(h.events, "sessions");
});

test("rejects unsupported structured tools and cleans up a failed native launch", async () => {
  const h = await harness();
  await h.open(undefined, {
    mcpServers: { test: { type: "stdio", command: "x", args: [] } },
  });
  await waitFor(h.events, "request.failed");
  expect(h.requests.some((request) => request.method === "workspace.create")).toBe(false);
  h.events.length = 0;
  h.fail("agent.start");
  await h.open();
  await waitFor(h.events, "request.failed");
  expect(h.requests.some((request) => request.method === "workspace.close")).toBe(true);
});

test("socket loss reports runtime failure; close cancels without deleting persisted history", async () => {
  const h = await harness();
  await h.open();
  await waitFor(h.events, "session.ready");
  await h.prompt();
  await waitFor(h.events, "session.prompt_result");
  for (const socket of h.sockets) socket.destroy();
  await waitFor(h.events, "session.runtime_failed");
  await h.connection.close();
  expect(h.requests.some((request) => request.method === "workspace.close")).toBe(false);
  await expect(h.connection.send({ type: "catalog", requestId: "late" })).rejects.toThrow("closed");
});

test("interrupt during native submission acknowledges the prompt and then cancels", async () => {
  const h = await harness();
  await h.open();
  await waitFor(h.events, "session.ready");
  h.holdPrompt();
  await h.prompt();
  await expect
    .poll(() => h.requests.some((request) => request.method === "agent.prompt"))
    .toBe(true);
  await h.send({
    type: "session.interrupt",
    requestId: "interrupt",
    sessionId: "session-1",
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  h.releasePrompt();
  await waitFor(h.events, "session.prompt_result");
  await waitFor(h.events, "request.completed");
  expect(h.events).toContainEqual(
    expect.objectContaining({ type: "session.turn", state: "canceled" }),
  );
  expect(h.requests.findIndex((request) => request.method === "agent.send_keys")).toBeGreaterThan(
    h.requests.findIndex((request) => request.method === "agent.prompt"),
  );
});

test("native registration runs through Paseo Agent lifecycle and history, not just RPCs", async () => {
  const h = await harness();
  const registry = new PluginAgentClientRegistry(createTestLogger());
  registry.replace([
    {
      ...h.provider,
      command: [process.execPath],
      connect: (request) => h.provider.connect({ ...request, launch: h.launch }),
    },
  ]);
  cleanups.push(() => registry.shutdown());
  const session = await registry
    .clients()
    .herdr!.createSession({ provider: "herdr", cwd: h.root, modeId: "codex" });
  const run = session.run("hello from Paseo");
  await expect
    .poll(() => h.requests.some((request) => request.method === "agent.prompt"))
    .toBe(true);
  h.setText("CLI ready\nReal native output");
  h.agent.agent_status = "idle";
  h.agent.completion_seq++;
  await expect(run).resolves.toMatchObject({ finalText: "Real native output" });
  const history = [];
  for await (const event of session.streamHistory()) history.push(event);
  expect(history).toContainEqual(
    expect.objectContaining({
      type: "timeline",
      item: expect.objectContaining({
        type: "assistant_message",
        text: expect.stringContaining("Real native output"),
      }),
    }),
  );
  await session.close();
  expect(h.requests.some((request) => request.method === "workspace.close")).toBe(false);
});

test("native pane exit events fail the attached Paseo session", async () => {
  const h = await harness();
  await h.open();
  await waitFor(h.events, "session.ready");
  h.event("pane.exited", { pane_id: "other" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(h.events.some((event) => event.type === "session.runtime_failed")).toBe(false);
  h.event("pane.exited", { pane_id: "pane-1" });
  await waitFor(h.events, "session.runtime_failed");
});

test("stale persistence fails instead of launching a replacement CLI", async () => {
  const h = await harness();
  await h.open({
    version: 1,
    data: { paneId: "pane-1", workspaceId: "stale", kind: "codex" },
  });
  await waitFor(h.events, "request.failed");
  expect(h.events).toContainEqual(
    expect.objectContaining({
      type: "request.failed",
      error: expect.objectContaining({ code: "stale_session" }),
    }),
  );
  expect(h.requests.some((request) => request.method === "agent.start")).toBe(false);
});

test.each(["agent", "cwd", "name"] as const)(
  "restore rejects mismatched live %s",
  async (field) => {
    const h = await harness();
    h.agent[field] = "not-the-persisted-session";
    await h.open({
      version: 1,
      data: { paneId: "pane-1", workspaceId: "workspace-1", kind: "codex" },
    });
    await waitFor(h.events, "request.failed");
    expect(h.events).toContainEqual(
      expect.objectContaining({
        type: "request.failed",
        error: expect.objectContaining({ code: "stale_session" }),
      }),
    );
  },
);

test("surfaces startup permission without a turn and navigates explicit choices", async () => {
  const h = await harness();
  h.agent.agent_status = "blocked";
  h.setText("Trust this folder?\n  1. Yes, I trust this folder\n> 2. No, exit");
  await h.open();
  await waitFor(h.events, "session.permission");
  const permission = h.events.find((event) => event.type === "session.permission");
  if (permission?.type !== "session.permission") throw new Error("Missing permission");
  expect(h.requests.some((request) => request.method === "agent.send_keys")).toBe(false);
  await h.send({
    type: "session.permission",
    sessionId: "session-1",
    permissionId: permission.request.id,
    response: { behavior: "allow", selectedActionId: "option-0" },
  });
  await waitFor(h.events, "session.permission_resolved");
  expect(
    h.requests
      .filter((request) => request.method === "agent.send_keys")
      .map((request) => request.params.keys),
  ).toEqual([["up"], ["enter"]]);
  for (const event of h.events) expect(ProviderEventSchema.safeParse(event).success).toBe(true);
});

test("rejects stale or mismatched permission decisions without sending keys", async () => {
  const h = await harness();
  h.agent.agent_status = "blocked";
  h.setText("Run command? [y/N]");
  await h.open();
  await waitFor(h.events, "session.permission");
  const permission = h.events.find((event) => event.type === "session.permission");
  if (permission?.type !== "session.permission") throw new Error("Missing permission");
  h.events.length = 0;
  await h.send({
    type: "session.permission",
    sessionId: "session-1",
    permissionId: permission.request.id,
    response: { behavior: "allow", selectedActionId: "no" },
  });
  await waitFor(h.events, "session.notice");
  h.events.length = 0;
  h.setText("Different command? [y/N]");
  await h.send({
    type: "session.permission",
    sessionId: "session-1",
    permissionId: permission.request.id,
    response: { behavior: "allow", selectedActionId: "yes" },
  });
  await waitFor(h.events, "session.notice");
  expect(h.requests.some((request) => request.method === "agent.send_keys")).toBe(false);
});

test("terminal controls bind to the attached session and retire on close", async () => {
  const terminals = new Map<string, HerdrTerminal>();
  const h = await harness(terminals);
  expect(terminals.has("other-session")).toBe(false);
  await h.open();
  await waitFor(h.events, "session.ready");
  const attached = terminals.get("session-1");
  if (!attached) throw new Error("Missing terminal");
  expect(
    await attached(terminal.input.parse({ sessionId: "session-1", operation: "read" })),
  ).toEqual({ text: "CLI ready" });
  await attached({
    sessionId: "session-1",
    operation: "text",
    text: "native input",
  });
  await attached({
    sessionId: "session-1",
    operation: "keys",
    keys: ["enter"],
  });
  expect(h.requests).toContainEqual(
    expect.objectContaining({
      method: "pane.send_text",
      params: { pane_id: "pane-1", text: "native input" },
    }),
  );
  expect(h.requests).toContainEqual(
    expect.objectContaining({
      method: "pane.send_keys",
      params: { pane_id: "pane-1", keys: ["enter"] },
    }),
  );
  await h.send({
    type: "session.close",
    sessionId: "session-1",
    requestId: "close",
  });
  await waitFor(h.events, "session.closed");
  expect(terminals.size).toBe(0);
  await expect(attached({ sessionId: "session-1", operation: "read" })).rejects.toThrow(
    "not available",
  );
});

test("session close retires its live terminal streams and rejects late input", async () => {
  const terminals = new Map<string, HerdrTerminal>();
  const h = await harness(terminals);
  await h.open();
  await waitFor(h.events, "session.ready");
  const endpoint = terminals.get("session-1");
  if (!endpoint?.attach) throw new Error("Missing stream endpoint");
  const frames: { type: string }[] = [];
  const handle = endpoint.attach("control", (frame) => frames.push(frame));
  await h.send({ type: "session.close", sessionId: "session-1", requestId: "close-stream" });
  await waitFor(h.events, "session.closed");
  expect(frames.filter((f) => f.type === "exit")).toHaveLength(1);
  await expect(handle.write("late")).rejects.toThrow("closed");
  handle.close();
  expect(frames.filter((f) => f.type === "exit")).toHaveLength(1);
});

test("does not issue another permission while native confirmation is settling", async () => {
  const h = await harness();
  h.agent.agent_status = "blocked";
  h.setText("Allow this command? [y/N]");
  await h.open();
  await waitFor(h.events, "session.permission");
  const event = h.events.find((item) => item.type === "session.permission");
  if (event?.type !== "session.permission") throw new Error("Missing permission");
  await h.send({
    type: "session.permission",
    sessionId: "session-1",
    permissionId: event.request.id,
    response: { behavior: "deny", selectedActionId: "no" },
  });
  await waitFor(h.events, "session.permission_resolved");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(h.events.filter((item) => item.type === "session.permission")).toHaveLength(1);
});
