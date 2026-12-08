import { beforeEach, describe, expect, test, vi } from "vitest";

import { createTestLogger } from "../../../../test-utils/test-logger.js";
import type { AgentSessionConfig, AgentStreamEvent } from "../../agent-sdk-types.js";
import type { TerminalExitInfo, TerminalSession } from "../../../../terminal/terminal.js";

const mockState = vi.hoisted(() => ({
  createTerminal: vi.fn(),
}));

vi.mock("../../../../terminal/terminal.js", () => ({
  createTerminal: mockState.createTerminal,
}));

import { TerminalTuiAgentClient } from "./terminal-tui-agent.js";
import { getTerminalTuiProviderSpec } from "./terminal-tui-specs.js";

const logger = createTestLogger();

/** 最小可控的 TerminalSession stub：手动触发输出与退出，记录注入的输入。 */
function createFakeTerminal() {
  const outputListeners = new Set<(msg: { type: "output"; data: string }) => void>();
  const exitListeners = new Set<(info: TerminalExitInfo) => void>();
  const inputs: string[] = [];
  let exited = false;

  function emitOutput(data: string): void {
    for (const listener of Array.from(outputListeners)) {
      listener({ type: "output", data });
    }
  }

  function fireExit(): void {
    if (exited) {
      return;
    }
    exited = true;
    for (const listener of Array.from(exitListeners)) {
      listener({ exitCode: 0, signal: null, lastOutputLines: [] });
    }
  }

  const terminal = {
    id: "fake-terminal",
    name: "fake-terminal",
    cwd: "/tmp",
    workspaceId: "terminal-tui",
    send: vi.fn((msg: { type: string; data?: string }) => {
      if (msg.type === "input" && msg.data !== undefined) {
        inputs.push(msg.data);
      }
    }),
    subscribe: vi.fn((listener: (msg: { type: "output"; data: string }) => void) => {
      outputListeners.add(listener);
      return () => {
        outputListeners.delete(listener);
      };
    }),
    onExit: vi.fn((listener: (info: TerminalExitInfo) => void) => {
      exitListeners.add(listener);
      return () => {
        exitListeners.delete(listener);
      };
    }),
    onCommandFinished: vi.fn(() => () => {}),
    onTitleChange: vi.fn(() => () => {}),
    onActivityChange: vi.fn(() => () => {}),
    getSize: vi.fn(() => ({ rows: 24, cols: 120 })),
    getState: vi.fn(),
    getStateSnapshot: vi.fn(),
    getReplayPreamble: vi.fn(() => ""),
    getTitle: vi.fn(() => undefined),
    getActivity: vi.fn(() => null),
    setActivity: vi.fn(),
    clearActivityAttention: vi.fn(() => false),
    setTitle: vi.fn(),
    getExitInfo: vi.fn(() => null),
    kill: vi.fn(() => fireExit()),
    killAndWait: vi.fn(async () => {
      fireExit();
    }),
    emitOutput,
    emitExit: fireExit,
    get inputs() {
      return inputs;
    },
  };

  return terminal;
}

function configFor(providerId: string, extra?: Partial<AgentSessionConfig>): AgentSessionConfig {
  return { provider: providerId, cwd: "/tmp", ...extra };
}

function createClient(providerId: string): TerminalTuiAgentClient {
  const spec = getTerminalTuiProviderSpec(providerId);
  if (!spec) {
    throw new Error(`unknown spec: ${providerId}`);
  }
  return new TerminalTuiAgentClient({ logger, provider: providerId, spec });
}

beforeEach(() => {
  mockState.createTerminal.mockReset();
});

describe("TERMINAL_TUI_PROVIDER_SPECS buildArgs", () => {
  const cases: Array<{
    id: string;
    none: string[];
    resume: string[];
    model: string[];
  }> = [
    { id: "opencode2", none: ["--auto"], resume: ["--auto", "-s", "s1"], model: ["--auto"] },
    {
      id: "mimocode",
      none: ["--trust"],
      resume: ["--trust", "--session", "s1"],
      model: ["--trust", "--model", "m1"],
    },
    { id: "mtr", none: [], resume: ["--session", "s1"], model: [] },
    {
      id: "antigravity",
      none: ["--dangerously-skip-permissions"],
      resume: ["--dangerously-skip-permissions", "--resume", "s1"],
      model: ["--dangerously-skip-permissions", "--model", "m1"],
    },
    { id: "dsh-tui", none: [], resume: ["--resume", "s1"], model: [] },
    {
      id: "ebsd",
      none: ["botmux", "--session-id", "--auth-mode", "service"],
      resume: ["botmux", "--session-id", "--auth-mode", "service", "--resume", "s1"],
      model: ["botmux", "--session-id", "--auth-mode", "service"],
    },
    {
      id: "reasonix",
      none: ["--yolo"],
      resume: ["--yolo", "--resume", "s1"],
      model: ["--yolo", "--model", "m1"],
    },
    {
      id: "codem",
      none: ["--yolo"],
      resume: ["--yolo", "--resume", "s1"],
      model: ["--yolo", "--model", "m1"],
    },
    {
      id: "zcode",
      none: ["--mode", "yolo"],
      resume: ["--mode", "yolo", "--resume", "s1"],
      model: ["--mode", "yolo", "--model", "m1"],
    },
    { id: "nca", none: [], resume: ["--resume", "s1"], model: ["--model", "m1"] },
  ];

  for (const entry of cases) {
    test(`${entry.id} 无 resume/无 model → ${JSON.stringify(entry.none)}`, () => {
      const spec = getTerminalTuiProviderSpec(entry.id);
      expect(spec).toBeDefined();
      expect(spec?.buildArgs()).toEqual(entry.none);
    });
    test(`${entry.id} 有 resume → ${JSON.stringify(entry.resume)}`, () => {
      const spec = getTerminalTuiProviderSpec(entry.id);
      expect(spec?.buildArgs({ resumeId: "s1" })).toEqual(entry.resume);
    });
    test(`${entry.id} 有 model → ${JSON.stringify(entry.model)}`, () => {
      const spec = getTerminalTuiProviderSpec(entry.id);
      expect(spec?.buildArgs({ model: "m1" })).toEqual(entry.model);
    });
  }
});

describe("TerminalTuiAgentSession 运行语义", () => {
  test("run 触发 turn_started → assistant_message → turn_completed，输入含 \\r", async () => {
    const fake = createFakeTerminal();
    mockState.createTerminal.mockResolvedValue(fake as unknown as TerminalSession);
    const client = createClient("opencode2");
    const session = await client.createSession(configFor("opencode2"));

    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    const resultPromise = session.run("hello");
    await vi.waitFor(() => expect(fake.inputs).toEqual(["hello\r"]));
    fake.emitOutput("assistant says hi\n");
    fake.emitExit();
    const result = await resultPromise;

    expect(result.canceled).toBe(false);
    expect(result.finalText).toContain("assistant says hi");
    const types = events.map((event) => event.type);
    expect(types[0]).toBe("turn_started");
    expect(types).toContain("turn_completed");
    const messageEvent = events.find(
      (event) => event.type === "timeline" && event.item.type === "assistant_message",
    );
    expect(messageEvent).toBeDefined();
    const turnStartedIndex = events.findIndex((event) => event.type === "turn_started");
    const messageIndex = events.findIndex(
      (event) => event.type === "timeline" && event.item.type === "assistant_message",
    );
    const turnCompletedIndex = events.findIndex((event) => event.type === "turn_completed");
    expect(turnStartedIndex).toBeLessThan(messageIndex);
    expect(messageIndex).toBeLessThan(turnCompletedIndex);
  });

  test("有 readyPattern 时先等输出匹配再注入", async () => {
    const fake = createFakeTerminal();
    mockState.createTerminal.mockResolvedValue(fake as unknown as TerminalSession);
    const client = createClient("codem");
    const session = await client.createSession(configFor("codem"));

    const resultPromise = session.run("hi");
    await vi.waitFor(() => expect(mockState.createTerminal).toHaveBeenCalled());
    expect(fake.inputs).toEqual([]);
    // 等 attachTerminal 完成（subscribe 注册后再注入输出，避免输出丢失）。
    await vi.waitFor(() => expect(fake.subscribe).toHaveBeenCalled());
    fake.emitOutput("Welcome! Type a task or use / @ ! for commands\n");
    await vi.waitFor(() => expect(fake.inputs).toEqual(["hi\r"]));
    fake.emitExit();
    await resultPromise;
  });

  test("interrupt 发送 cancelKey 并 emit turn_canceled", async () => {
    const fake = createFakeTerminal();
    mockState.createTerminal.mockResolvedValue(fake as unknown as TerminalSession);
    const client = createClient("reasonix");
    const session = await client.createSession(configFor("reasonix"));

    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    const resultPromise = session.run("hi");
    await vi.waitFor(() => expect(fake.inputs).toEqual(["hi\r"]));
    await session.interrupt();
    const result = await resultPromise;

    expect(fake.inputs).toEqual(["hi\r", "\x1b"]);
    expect(result.canceled).toBe(true);
    expect(events.some((event) => event.type === "turn_canceled")).toBe(true);
    expect(events.some((event) => event.type === "turn_completed")).toBe(false);
  });

  test("resumeSession 把 nativeHandle 拼入 args 并报告 persistence", async () => {
    const fake = createFakeTerminal();
    mockState.createTerminal.mockResolvedValue(fake as unknown as TerminalSession);
    const client = createClient("opencode2");
    const session = await client.resumeSession(
      { provider: "opencode2", sessionId: "thread-1", nativeHandle: "thread-1" },
      { cwd: "/tmp" },
    );

    expect(session.id).toBe("thread-1");
    const resultPromise = session.run("hi");
    await vi.waitFor(() => expect(fake.inputs).toEqual(["hi\r"]));
    fake.emitExit();
    await resultPromise;

    const options = mockState.createTerminal.mock.calls[0]?.[0] as {
      command: string;
      args: string[];
    };
    expect(options.command).toBe("opencode2");
    expect(options.args).toEqual(["--auto", "-s", "thread-1"]);
    expect(session.describePersistence()).toEqual({
      provider: "opencode2",
      sessionId: "thread-1",
      nativeHandle: "thread-1",
    });
  });

  test("mtr 首条 prompt 经 --prompt 注入 spawn args，不经 send", async () => {
    const fake = createFakeTerminal();
    mockState.createTerminal.mockResolvedValue(fake as unknown as TerminalSession);
    const client = createClient("mtr");
    const session = await client.createSession(configFor("mtr"));

    const resultPromise = session.run("first prompt");
    await vi.waitFor(() => expect(mockState.createTerminal).toHaveBeenCalled());
    const options = mockState.createTerminal.mock.calls[0]?.[0] as {
      args: string[];
    };
    expect(options.args).toEqual(["--prompt", "first prompt"]);
    expect(fake.inputs).toEqual([]);
    // 等 onExit 监听注册后再触发退出，否则 turn 永不完成。
    await vi.waitFor(() => expect(fake.onExit).toHaveBeenCalled());
    fake.emitExit();
    const result = await resultPromise;
    expect(result.canceled).toBe(false);
  });
});

describe("TerminalTuiAgentClient unsupported 面", () => {
  test("fetchCatalog 空、listImportableSessions 空", async () => {
    const client = createClient("opencode2");
    await expect(client.fetchCatalog()).resolves.toEqual({ models: [], modes: [] });
    await expect(client.listImportableSessions()).resolves.toEqual([]);
  });

  test("session 的 modes/permissions 面为空", async () => {
    mockState.createTerminal.mockResolvedValue(createFakeTerminal() as unknown as TerminalSession);
    const client = createClient("opencode2");
    const session = await client.createSession(configFor("opencode2"));
    await expect(session.getAvailableModes()).resolves.toEqual([]);
    await expect(session.getCurrentMode()).resolves.toBeNull();
    expect(session.getPendingPermissions()).toEqual([]);
  });
});
