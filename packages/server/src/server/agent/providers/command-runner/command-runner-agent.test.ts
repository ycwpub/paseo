import { describe, expect, test, vi } from "vitest";

import { createTestLogger } from "../../../../test-utils/test-logger.js";
import type { AgentSessionConfig, AgentStreamEvent } from "../../agent-sdk-types.js";
import { CommandRunnerAgentClient } from "./command-runner-agent.js";
import type { ChildProcessLike, SpawnFn } from "./command-runner-agent.js";
import { COMMAND_RUNNER_PARSE, getCommandRunnerProviderSpec } from "./command-runner-specs.js";

const logger = createTestLogger();

/** 可手动触发的 fake 子进程：记录 argv、stdout/stderr/close/error 监听与 kill。 */
interface FakeChild {
  command: string;
  args: string[];
  options: { cwd: string; env?: Record<string, string> };
  emitStdout(chunk: string): void;
  emitStderr(chunk: string): void;
  fireClose(code?: number | null, signal?: string | null): void;
  fireError(error: Error): void;
  killSignals: string[];
}

function createFakeSpawn(): { spawn: SpawnFn; children: FakeChild[] } {
  const children: FakeChild[] = [];
  const spawn: SpawnFn = (command, args, options) => {
    const stdoutListeners: Array<(chunk: string) => void> = [];
    const stderrListeners: Array<(chunk: string) => void> = [];
    const closeListeners: Array<(code: number | null, signal: string | null) => void> = [];
    const errorListeners: Array<(error: Error) => void> = [];
    const killSignals: string[] = [];

    const child = {
      stdout: {
        on: (_event: string, listener: (chunk: string) => void): void => {
          stdoutListeners.push(listener);
        },
      },
      stderr: {
        on: (_event: string, listener: (chunk: string) => void): void => {
          stderrListeners.push(listener);
        },
      },
      kill: (signal?: string): boolean => {
        if (signal) {
          killSignals.push(signal);
        }
        return true;
      },
      on: (event: string, listener: unknown): void => {
        if (event === "close") {
          closeListeners.push(listener as (code: number | null, signal: string | null) => void);
        }
        if (event === "error") {
          errorListeners.push(listener as (error: Error) => void);
        }
      },
    } as unknown as ChildProcessLike;

    children.push({
      command,
      args,
      options,
      emitStdout: (chunk) => stdoutListeners.forEach((l) => l(chunk)),
      emitStderr: (chunk) => stderrListeners.forEach((l) => l(chunk)),
      fireClose: (code = 0, signal = null) => closeListeners.forEach((l) => l(code, signal)),
      fireError: (error) => errorListeners.forEach((l) => l(error)),
      killSignals,
    });

    return child;
  };
  return { spawn, children };
}

function configFor(providerId: string, extra?: Partial<AgentSessionConfig>): AgentSessionConfig {
  return { provider: providerId, cwd: "/tmp", ...extra };
}

function createClient(providerId: string, spawn: SpawnFn): CommandRunnerAgentClient {
  const spec = getCommandRunnerProviderSpec(providerId);
  if (!spec) {
    throw new Error(`unknown spec: ${providerId}`);
  }
  return new CommandRunnerAgentClient({ logger, provider: providerId, spec, spawn });
}

describe("COMMAND_RUNNER_PROVIDER_SPECS buildArgs", () => {
  const cases: Array<{
    id: string;
    none: string[];
    resume: string[];
    model: string[];
  }> = [
    {
      id: "mir",
      none: ["--output-format", "text", "-y"],
      resume: ["--output-format", "text", "--session-id", "s1", "-y"],
      model: ["--output-format", "text", "-y"],
    },
    {
      id: "mojo",
      none: ["-p", "--output-format", "stream-json", "--include-partial"],
      resume: ["-p", "--output-format", "stream-json", "--include-partial", "-r", "s1"],
      model: ["-p", "--output-format", "stream-json", "--include-partial", "--model", "m1"],
    },
    {
      id: "dsh",
      none: ["--profile", "botmux"],
      resume: ["--profile", "botmux"],
      model: ["--profile", "botmux", "--model", "m1"],
    },
  ];

  for (const entry of cases) {
    test(`${entry.id} 无 resume/无 model → ${JSON.stringify(entry.none)}`, () => {
      const spec = getCommandRunnerProviderSpec(entry.id);
      expect(spec).toBeDefined();
      expect(spec?.buildArgs()).toEqual(entry.none);
    });
    test(`${entry.id} 有 resume → ${JSON.stringify(entry.resume)}`, () => {
      const spec = getCommandRunnerProviderSpec(entry.id);
      expect(spec?.buildArgs({ resumeId: "s1" })).toEqual(entry.resume);
    });
    test(`${entry.id} 有 model → ${JSON.stringify(entry.model)}`, () => {
      const spec = getCommandRunnerProviderSpec(entry.id);
      expect(spec?.buildArgs({ model: "m1" })).toEqual(entry.model);
    });
  }
});

describe("COMMAND_RUNNER_PARSE 纯函数", () => {
  test("plain 剥离 ANSI 并按行切分、过滤空行", () => {
    expect(COMMAND_RUNNER_PARSE.plain("\x1b[31mhello\x1b[0m\n\nworld\r\n")).toEqual([
      "hello",
      "world",
    ]);
  });

  test("mojo NDJSON 抽取 text_delta/result 文本字段并跳过非法行", () => {
    const chunk = [
      JSON.stringify({ type: "text_delta", text: "Hel" }),
      "not-a-json-line",
      JSON.stringify({ type: "result", status: "ok", result: "done" }),
    ].join("\n");
    expect(COMMAND_RUNNER_PARSE.mojo(chunk)).toEqual(["Hel", "done"]);
  });

  test("dsh JSON-RPC 抽取 assistant/message 文本块并忽略其它通知", () => {
    const chunk = [
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session.event",
        params: {
          event: {
            type: "assistant/message",
            data: { message: { content: [{ type: "text", text: "hello" }] } },
          },
        },
      }),
      JSON.stringify({ jsonrpc: "2.0", method: "session.status", params: { status: "idle" } }),
    ].join("\n");
    expect(COMMAND_RUNNER_PARSE.dsh(chunk)).toEqual(["hello"]);
  });
});

describe("CommandRunnerAgentSession 运行语义", () => {
  test("run 触发 turn_started → assistant_message → turn_completed", async () => {
    const { spawn, children } = createFakeSpawn();
    const client = createClient("mir", spawn);
    const session = await client.createSession(configFor("mir"));

    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    const resultPromise = session.run("hi");
    await vi.waitFor(() => expect(children).toHaveLength(1));
    children[0].emitStdout("assistant says hi\n");
    children[0].fireClose();
    const result = await resultPromise;

    expect(result.canceled).toBe(false);
    expect(result.finalText).toContain("assistant says hi");
    const types = events.map((event) => event.type);
    expect(types[0]).toBe("turn_started");
    expect(types).toContain("turn_completed");
    expect(
      events.some((event) => event.type === "timeline" && event.item.type === "assistant_message"),
    ).toBe(true);
  });

  test("mir 的 prompt 经 -p 注入在最前，--session-id 复用会话 id", async () => {
    const { spawn, children } = createFakeSpawn();
    const client = createClient("mir", spawn);
    const session = await client.createSession(configFor("mir"));

    const resultPromise = session.run("hello");
    await vi.waitFor(() => expect(children).toHaveLength(1));
    expect(children[0].command).toBe("mircli");
    expect(children[0].args).toEqual([
      "-p",
      "hello",
      "--output-format",
      "text",
      "--session-id",
      session.id,
      "-y",
    ]);
    children[0].fireClose();
    await resultPromise;
  });

  test("mojo resume 把 nativeHandle 拼入 -r 并报告 persistence", async () => {
    const { spawn, children } = createFakeSpawn();
    const client = createClient("mojo", spawn);
    const session = await client.resumeSession(
      { provider: "mojo", sessionId: "sid-1", nativeHandle: "sid-1" },
      { cwd: "/tmp" },
    );

    expect(session.id).toBe("sid-1");
    const resultPromise = session.run("hi");
    await vi.waitFor(() => expect(children).toHaveLength(1));
    expect(children[0].args).toEqual([
      "-p",
      "--output-format",
      "stream-json",
      "--include-partial",
      "-r",
      "sid-1",
      "hi",
    ]);
    children[0].fireClose();
    await resultPromise;

    expect(session.describePersistence()).toEqual({
      provider: "mojo",
      sessionId: "sid-1",
      nativeHandle: "sid-1",
    });
  });

  test("interrupt kill 子进程并 emit turn_canceled", async () => {
    const { spawn, children } = createFakeSpawn();
    const client = createClient("mir", spawn);
    const session = await client.createSession(configFor("mir"));

    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    const resultPromise = session.run("hi");
    await vi.waitFor(() => expect(children).toHaveLength(1));
    await session.interrupt();
    const result = await resultPromise;

    expect(result.canceled).toBe(true);
    expect(children[0].killSignals).toContain("SIGTERM");
    expect(events.some((event) => event.type === "turn_canceled")).toBe(true);
    expect(events.some((event) => event.type === "turn_completed")).toBe(false);
  });

  test("spawn error 触发 turn_failed 并结束", async () => {
    const { spawn, children } = createFakeSpawn();
    const client = createClient("mir", spawn);
    const session = await client.createSession(configFor("mir"));

    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    const resultPromise = session.run("hi");
    await vi.waitFor(() => expect(children).toHaveLength(1));
    children[0].fireError(new Error("ENOENT"));
    await resultPromise;

    expect(events.some((event) => event.type === "turn_failed")).toBe(true);
    expect(events.some((event) => event.type === "turn_completed")).toBe(false);
  });
});

describe("CommandRunnerAgentSession finalText reducer 语义", () => {
  test("mojo finalText 经 reducer 只取 result，timeline 仍含流式全量", async () => {
    const { spawn, children } = createFakeSpawn();
    const client = createClient("mojo", spawn);
    const session = await client.createSession(configFor("mojo"));

    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    const resultPromise = session.run("hi");
    await vi.waitFor(() => expect(children).toHaveLength(1));
    children[0].emitStdout(JSON.stringify({ type: "text_delta", text: "stream part" }) + "\n");
    children[0].emitStdout(
      JSON.stringify({ type: "result", status: "ok", result: "final answer" }) + "\n",
    );
    children[0].fireClose();
    const result = await resultPromise;

    expect(result.finalText).toBe("final answer");
    const timelineTexts: string[] = [];
    for (const event of events) {
      if (event.type === "timeline" && event.item.type === "assistant_message") {
        timelineTexts.push(event.item.text);
      }
    }
    expect(timelineTexts).toContain("stream part");
    expect(timelineTexts).toContain("final answer");
  });

  test("dsh finalText 经 reducer 只取最后一条 assistant/message，timeline 仍含全部消息", async () => {
    const { spawn, children } = createFakeSpawn();
    const client = createClient("dsh", spawn);
    const session = await client.createSession(configFor("dsh"));

    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    const assistantEvent = (text: string): string =>
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session.event",
        params: {
          event: {
            type: "assistant/message",
            data: { message: { content: [{ type: "text", text }] } },
          },
        },
      });

    const resultPromise = session.run("hi");
    await vi.waitFor(() => expect(children).toHaveLength(1));
    children[0].emitStdout(assistantEvent("first step") + "\n");
    children[0].emitStdout(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session.event",
        params: {
          event: {
            type: "assistant/message",
            data: {
              message: {
                content: [
                  { type: "text", text: "ab" },
                  { type: "text", text: "cd" },
                ],
              },
            },
          },
        },
      }) + "\n",
    );
    children[0].fireClose();
    const result = await resultPromise;

    expect(result.finalText).toBe("abcd");
    const timelineTexts: string[] = [];
    for (const event of events) {
      if (event.type === "timeline" && event.item.type === "assistant_message") {
        timelineTexts.push(event.item.text);
      }
    }
    expect(timelineTexts).toEqual(["first step", "ab", "cd"]);
  });
});

describe("CommandRunnerAgentClient unsupported 面", () => {
  test("fetchCatalog 空、listImportableSessions 空", async () => {
    const { spawn } = createFakeSpawn();
    const client = createClient("mir", spawn);
    await expect(client.fetchCatalog()).resolves.toEqual({ models: [], modes: [] });
    await expect(client.listImportableSessions()).resolves.toEqual([]);
  });

  test("session 的 modes/permissions 面为空", async () => {
    const { spawn } = createFakeSpawn();
    const client = createClient("mir", spawn);
    const session = await client.createSession(configFor("mir"));
    await expect(session.getAvailableModes()).resolves.toEqual([]);
    await expect(session.getCurrentMode()).resolves.toBeNull();
    expect(session.getPendingPermissions()).toEqual([]);
  });
});
