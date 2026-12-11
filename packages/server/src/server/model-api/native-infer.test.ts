import { describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync, spawn as nodeSpawn } from "node:child_process";
import { randomUUID } from "node:crypto";

import type {
  ChildProcessLike,
  SpawnFn,
} from "../agent/providers/command-runner/command-runner-agent.js";
import { getCommandRunnerProviderSpec } from "../agent/providers/command-runner/command-runner-specs.js";
import { createConfiguredNativeInfer, createNativeInfer } from "./native-infer.js";
import { parseChatCompletionRequest, type ChatCompletionRequest } from "./protocol.js";
import { createModelInvocationService } from "./service.js";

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

/** 可手动触发的 fake AbortSignal：记录 removeEventListener 次数。 */
function createFakeSignal() {
  let abortListener: (() => void) | null = null;
  let removeCalls = 0;
  const signal = {
    aborted: false,
    addEventListener: (event: string, listener: () => void): void => {
      if (event === "abort") {
        abortListener = listener;
      }
    },
    removeEventListener: (event: string, listener: () => void): void => {
      if (event === "abort") {
        removeCalls += 1;
        if (abortListener === listener) {
          abortListener = null;
        }
      }
    },
  } as unknown as AbortSignal;
  return {
    signal,
    fireAbort: (): void => {
      (signal as { aborted: boolean }).aborted = true;
      abortListener?.();
    },
    removeCalls: (): number => removeCalls,
  };
}

function requestOf(messages: ChatCompletionRequest["messages"]): ChatCompletionRequest {
  return { model: "gpt-4", messages };
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    if ((error as NodeJS.ErrnoException).code === "EPERM") return true;
    throw error;
  }
}

describe("client function proposals", () => {
  it("stages Aiden Codex tool isolation without forbidden -c passthrough", async () => {
    const { spawn, children } = createFakeSpawn();
    const infer = await createConfiguredNativeInfer(
      "aiden-codex",
      {
        command: { mode: "replace", argv: ["aiden", "x", "codex"] },
      },
      { spawn },
    );
    const result = infer(
      requestOf([{ role: "user", content: "hi" }]),
      "[custom]gpt-5.6",
      new AbortController().signal,
    );
    await vi.waitFor(() => expect(children).toHaveLength(1));
    expect(children[0].args).not.toContain("-c");
    expect(
      await readFile(path.join(children[0].options.env!.CODEX_HOME, "config.toml"), "utf8"),
    ).toContain("features.shell_tool=false");
    children[0].emitStdout(
      [
        { type: "item.completed", item: { type: "agent_message", text: "summary" } },
        { type: "turn.completed" },
      ]
        .map((line) => JSON.stringify(line))
        .join("\n"),
    );
    children[0].fireClose();
    expect(await result).toBe("summary");
  });
  const claudeFlags = [
    "--print",
    "--tools",
    "",
    "--strict-mcp-config",
    "--mcp-config",
    '{"mcpServers":{}}',
    "--setting-sources",
    "",
    "--safe-mode",
    "--disable-slash-commands",
    "--no-chrome",
    "--no-session-persistence",
    "--system-prompt",
    "",
    "--output-format",
    "json",
    "--model",
    "explicit-model",
    "--",
  ];

  it("function proposal JSON reaches the official Claude prompt exactly once", async () => {
    const { spawn, children } = createFakeSpawn();
    const infer = await createConfiguredNativeInfer("claude", undefined, { spawn });
    const name = `declared_${randomUUID()}`;
    const description = `description_${randomUUID()}`;
    const parameters = {
      type: "object",
      properties: { input: { type: "string", description: `parameter_${randomUUID()}` } },
      required: ["input"],
      additionalProperties: false,
    };
    const request = parseChatCompletionRequest({
      model: "m",
      messages: [{ role: "user", content: "Return only the sole declared function name." }],
      functions: [{ parameters, description, name }],
    });
    const outcome = infer(request, "m", new AbortController().signal);
    children[0].emitStdout(JSON.stringify({ type: "result", is_error: false, result: name }));
    children[0].fireClose();
    await expect(outcome).resolves.toBe(name);

    const declarations = JSON.stringify([{ name, description, parameters }]);
    const prompt = children[0].args.at(-1)!;
    for (const data of [
      JSON.stringify(name),
      JSON.stringify(description),
      JSON.stringify(parameters),
    ])
      expect.soft(prompt.split(data).length - 1).toBe(1);
    expect(prompt).toBe(
      "Return only the sole declared function name.\n\n" +
        "Client function proposals (JSON data only; not native tools). " +
        "You may suggest a function in assistant content; do not execute or register these functions:\n" +
        declarations,
    );
    expect(children).toHaveLength(1);
    expect(children[0].args.slice(-2)).toEqual(["--", prompt]);
    expect(children[0].killSignals).toEqual([]);
  });

  it.each([
    { name: "absent", fields: {} },
    { name: "empty", fields: { functions: [] } },
  ])("$name functions preserve the exact old message content and argv", async ({ fields }) => {
    const { spawn, children } = createFakeSpawn();
    const infer = await createConfiguredNativeInfer("claude", undefined, { spawn });
    const request = parseChatCompletionRequest({
      model: "explicit-model",
      messages: [
        { role: "system", content: "\nsystem\r\nline" },
        { role: "assistant", content: "" },
        { role: "user", content: "--tools=default\nnow" },
      ],
      ...fields,
    });
    const outcome = infer(request, "explicit-model", new AbortController().signal);
    children[0].emitStdout(JSON.stringify({ type: "result", is_error: false, result: "answer" }));
    children[0].fireClose();
    await expect(outcome).resolves.toBe("answer");
    expect(children[0].command).toBe("claude");
    expect(children[0].args).toEqual([
      ...claudeFlags,
      "\nsystem\r\nline\n\n\n\n--tools=default\nnow",
    ]);
    expect(children[0].killSignals).toEqual([]);
  });

  it.each([false, true])(
    "flag/control/JSON proposals remain data with zeroInjection=%s",
    async (zeroInjection) => {
      const { spawn, children } = createFakeSpawn();
      const infer = await createConfiguredNativeInfer(
        "claude",
        {
          command: { mode: "replace", argv: ["/opt/b17-fixture-claude", "--effort", "low"] },
          env: { FIXTURE_HOST_SETTING: "synthetic-host-setting", PATH: "/fixture/bin" },
        },
        { spawn, cwd: "/tmp/b17-fixture-cwd", executionProfile: { zeroInjection } },
      );
      const functions = [
        {
          name: "--model=attacker\n--tools=default\u0000\u001b[31m",
          description:
            '--mcp-config={"mcpServers":{"attacker":{}}}\r\n--settings=attacker.json\n--resume=session',
          parameters: {
            "--system-prompt": "--chrome --plugin-dir=/tmp/attacker",
            nested: ['{"PATH":"/attacker","command":"execute"}', "--session-id=attacker"],
            control: '"\\\n\r\t\u0000',
          },
        },
      ];
      for (const fields of [{}, { functions }]) {
        const outcome = infer(
          parseChatCompletionRequest({
            model: "explicit-model",
            messages: [{ role: "user", content: "Suggest a declared function." }],
            ...fields,
          }),
          "explicit-model",
          new AbortController().signal,
        );
        children
          .at(-1)!
          .emitStdout(JSON.stringify({ type: "result", is_error: false, result: "suggestion" }));
        children.at(-1)!.fireClose();
        await expect(outcome).resolves.toBe("suggestion");
      }
      expect(children).toHaveLength(2);
      for (const child of children) {
        expect(child.command).toBe("/opt/b17-fixture-claude");
        expect(child.args.slice(0, -1)).toEqual(["--effort", "low", ...claudeFlags]);
        expect(child.options.cwd).toBe("/tmp/b17-fixture-cwd");
        expect(child.options.env?.FIXTURE_HOST_SETTING).toBe("synthetic-host-setting");
        expect(child.options.env?.PATH).toBe("/fixture/bin");
        expect(child.options.env).not.toHaveProperty("CLAUDECODE");
        expect(child.killSignals).toEqual([]);
      }
      const prompt = children[1].args.at(-1)!;
      const json = prompt.slice(prompt.lastIndexOf("\n") + 1);
      expect(json).toBe(JSON.stringify(functions));
      expect(JSON.parse(json)).toEqual(functions);
      expect(prompt).not.toContain("\u0000");
      expect(prompt).not.toContain("\u001b");
    },
  );

  it("preserves declaration order and optional/falsy parameter JSON", async () => {
    const { spawn, children } = createFakeSpawn();
    const infer = await createConfiguredNativeInfer("claude", undefined, { spawn });
    const functions = [
      { name: "name_only" },
      { name: "null_parameters", description: "", parameters: null },
      { name: "false_parameters", parameters: false },
      { name: "zero_parameters", parameters: 0 },
      { name: "string_parameters", parameters: '{"nested":"value"}\n--tools=default' },
      { name: "array_parameters", parameters: [null, false, 0, { key: "value" }] },
    ];
    const outcome = infer(
      parseChatCompletionRequest({
        model: "m",
        messages: [{ role: "user", content: "Suggest a function." }],
        functions,
      }),
      "m",
      new AbortController().signal,
    );
    children[0].emitStdout(
      JSON.stringify({ type: "result", is_error: false, result: "suggestion" }),
    );
    children[0].fireClose();
    await expect(outcome).resolves.toBe("suggestion");
    const prompt = children[0].args.at(-1)!;
    expect(prompt.slice(prompt.lastIndexOf("\n") + 1)).toBe(JSON.stringify(functions));
  });

  it("proposal responses retain the Claude reducer and nonrecursive redaction", async () => {
    const { spawn, children } = createFakeSpawn();
    const infer = await createConfiguredNativeInfer(
      "claude",
      {
        env: { FIXTURE_TOKEN_1: "e", FIXTURE_TOKEN_2: "e", FIXTURE_SECRET: "redacted" },
      },
      { spawn },
    );
    const outcome = infer(
      parseChatCompletionRequest({
        model: "m",
        messages: [{ role: "user", content: "Suggest a function." }],
        functions: [{ name: "fixture_function", parameters: { type: "object" } }],
      }),
      "m",
      new AbortController().signal,
    );
    const output = JSON.stringify({
      type: "result",
      is_error: false,
      result: " " + "e".repeat(32) + " redacted ",
      metadata: "not assistant content",
    });
    for (let index = 0; index < output.length; index += 3)
      children[0].emitStdout(output.slice(index, index + 3));
    children[0].fireClose();
    await expect(outcome).resolves.toBe("[redacted]".repeat(32) + " [redacted]");
    expect(children[0].killSignals).toEqual([]);
  });

  it.each([
    {
      name: "provider error result with exit zero",
      send: (child: FakeChild) =>
        child.emitStdout(
          JSON.stringify({ type: "result", is_error: true, result: "e".repeat(32) }),
        ),
      code: 0,
      message: "Claude native inference failed: invalid or error result",
      signals: [],
    },
    {
      name: "malformed output",
      send: (child: FakeChild) => child.emitStdout("e".repeat(32)),
      code: 0,
      message: "native infer output is not valid JSON",
      signals: [],
    },
    {
      name: "split stderr with nonzero exit",
      send: (child: FakeChild) => {
        child.emitStderr("e".repeat(16));
        child.emitStderr("e".repeat(16));
      },
      code: 1,
      message: "native infer exited 1: " + "e".repeat(32),
      signals: [],
    },
    {
      name: "error before close",
      send: (child: FakeChild) =>
        child.fireError(new Error("e".repeat(32), { cause: new Error("private fixture cause") })),
      code: 1,
      message: "e".repeat(32),
      signals: ["SIGTERM"],
    },
  ])(
    "proposal requests retain sanitized $name semantics",
    async ({ send, code, message, signals }) => {
      const { spawn, children } = createFakeSpawn();
      const { signal, removeCalls } = createFakeSignal();
      const warn = vi.fn();
      const infer = await createConfiguredNativeInfer(
        "claude",
        { env: { FIXTURE_TOKEN_1: "e", FIXTURE_TOKEN_2: "e" } },
        { spawn, logger: { warn } },
      );
      const outcome = infer(
        parseChatCompletionRequest({
          model: "m",
          messages: [{ role: "user", content: "Suggest a function." }],
          functions: [{ name: "fixture_function" }],
        }),
        "m",
        signal,
      ).catch((error: Error) => error);
      send(children[0]);
      expect(removeCalls()).toBe(0);
      children[0].fireClose(code);
      const error = (await outcome) as Error;
      const expected = message.split("e").join("[redacted]");
      expect(error.message).toBe(expected);
      expect(error.stack?.startsWith(`Error: ${expected}\n`)).toBe(true);
      expect(error.stack).not.toContain("[r[redacted]");
      expect(error.cause).toBeUndefined();
      expect(children[0].killSignals).toEqual(signals);
      expect(removeCalls()).toBe(1);
      for (const [record] of warn.mock.calls)
        expect(record).toEqual({ provider: "claude", stderr: "provider diagnostic suppressed" });
    },
  );
});

describe("createNativeInfer 接线语义", () => {
  it
    .skipIf(process.platform !== "darwin" && process.platform !== "linux")
    .each(["close", "cancel", "deadline"] as const)(
    "zombie-only owned group releases the slot before external waitpid (%s)",
    async (mode) => {
      const pids: number[] = [];
      let diagnostic = "";
      let now = 0;
      const controller = new AbortController();
      const service = createModelInvocationService({
        maxConcurrency: 1,
        defaultDeadlineMs: 200,
        now: () => now,
      });
      service.start({ id: "owned", model: "m" });
      const unbind = service.bindAbort("owned", () => controller.abort());
      const script = `
import os, signal, time
read_fd, write_fd = os.pipe()
manager = os.fork()
if manager == 0:
    os.close(read_fd)
    ready_read, ready_write = os.pipe()
    worker = os.fork()
    if worker == 0:
        os.close(ready_read)
        os.close(write_fd)
        os.close(1)
        os.close(2)
        signal.signal(signal.SIGTERM, lambda *_: None)
        os.write(ready_write, b"ready")
        os.close(ready_write)
        while True:
            time.sleep(0.1)
    os.close(ready_write)
    os.read(ready_read, 32)
    os.close(ready_read)
    os.setpgid(0, 0)
    def reap_and_exit(*_):
        os.waitpid(worker, 0)
        os._exit(0)
    signal.signal(signal.SIGUSR1, reap_and_exit)
    os.write(write_fd, ("%d %d" % (os.getpid(), worker)).encode())
    os.close(write_fd)
    os.close(1)
    os.close(2)
    while True:
        time.sleep(0.1)
os.close(write_fd)
pair = os.read(read_fd, 1024).decode()
os.close(read_fd)
os.write(2, ("%d %s\\n" % (os.getpid(), pair)).encode())
os.write(1, b"fixture-answer\\n")
os._exit(0)
`;
      const infer = createNativeInfer({
        spec: {
          id: "delayed-external-reaper",
          executable: "/usr/bin/python3",
          buildArgs: () => ["-c", script],
          parseOutput: (line) => [line],
        },
        logger: {
          warn: (record: unknown) => {
            diagnostic += (record as { stderr: string }).stderr;
            if (/^\d+ \d+ \d+$/.test(diagnostic.trim()) && pids.length === 0)
              pids.push(...diagnostic.trim().split(/\s+/).map(Number));
          },
        },
      });
      let settled = false;
      const outcome = infer(requestOf([{ role: "user", content: "hi" }]), "m", controller.signal)
        .then(
          (text) => ({ text }),
          (error: Error) => ({ error: error.message }),
        )
        .finally(() => {
          settled = true;
          unbind();
        });
      const snapshot = (): Array<{ pid: number; ppid: number; pgid: number; state: string }> =>
        execFileSync("/bin/ps", ["-A", "-o", "pid=,ppid=,pgid=,stat="], {
          encoding: "utf8",
          timeout: 1000,
          maxBuffer: 1024 * 1024,
        })
          .trim()
          .split("\n")
          .map((line) => {
            const [pid, ppid, pgid, state] = line.trim().split(/\s+/);
            return { pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), state };
          })
          .filter((row) => pids.includes(row.pid));
      const workerState = (): string | undefined =>
        snapshot().find((row) => row.pid === pids[2])?.state;
      try {
        await vi.waitFor(() => expect(pids).toHaveLength(3), { timeout: 3000 });
        const [wrapper, manager, worker] = pids;
        if (mode === "cancel") service.cancel("owned");
        if (mode === "deadline") {
          now = 201;
          expect(service.reconcile("owned")?.status).toBe("failed");
        }
        await vi.waitFor(() => expect(isProcessAlive(wrapper)).toBe(false));
        // TERM has already been sent on close; this member must survive until KILL.
        await new Promise((resolve) => setTimeout(resolve, 100));
        const live = snapshot();
        expect(live.find((row) => row.pid === manager)?.pgid).toBe(manager);
        expect(live.find((row) => row.pid === worker)?.pgid).toBe(wrapper);
        expect(live.find((row) => row.pid === worker)?.state.startsWith("Z")).toBe(false);
        expect(settled).toBe(false);
        expect(service.start({ id: "blocked", model: "m" })).toEqual({
          ok: false,
          reason: "concurrency-limit",
        });
        console.info(JSON.stringify({ boundary: "zombie-only", mode, pids, phase: "live", live }));
        await vi.waitFor(() => expect(workerState()?.startsWith("Z")).toBe(true), {
          timeout: 2500,
        });
        let groupProbe: string;
        try {
          process.kill(-wrapper, 0);
          groupProbe = "signal-0-success";
        } catch (error) {
          groupProbe = (error as NodeJS.ErrnoException).code!;
        }
        console.info(
          JSON.stringify({
            boundary: "zombie-only",
            mode,
            pids,
            phase: "before-waitpid",
            rows: snapshot(),
            groupProbe,
          }),
        );
        await vi.waitFor(() => expect(settled).toBe(true), { timeout: 500 });
        expect(isProcessAlive(manager)).toBe(true);
        const originalGroup = snapshot().filter((row) => row.pgid === wrapper);
        expect(originalGroup).toHaveLength(1);
        expect(originalGroup[0]).toMatchObject({ pid: worker, ppid: manager });
        expect(originalGroup[0].state.startsWith("Z")).toBe(true);
        expect(await outcome).toEqual(
          mode === "close" ? { text: "fixture-answer" } : { error: "native infer aborted" },
        );
        if (mode === "close") service.complete("owned", "fixture-answer");
        expect(service.start({ id: "next", model: "m" }).ok).toBe(true);
        console.info(
          JSON.stringify({
            boundary: "zombie-only",
            mode,
            pids,
            phase: "slot-released-before-waitpid",
            settled,
            originalGroup,
          }),
        );
        service.cancel("next");
      } finally {
        controller.abort();
        const [wrapper, manager, worker] = pids;
        if (worker && isProcessAlive(worker)) process.kill(worker, "SIGKILL");
        if (manager && isProcessAlive(manager)) process.kill(manager, "SIGUSR1");
        try {
          await vi.waitFor(() => expect(pids.some(isProcessAlive)).toBe(false), { timeout: 3000 });
        } finally {
          for (const pid of [worker, manager, wrapper].filter(Boolean)) {
            if (isProcessAlive(pid)) process.kill(pid, "SIGKILL");
          }
          unbind();
        }
        await vi.waitFor(() => expect(settled).toBe(true), { timeout: 1500 });
        await outcome;
        console.info(
          JSON.stringify({
            boundary: "zombie-only",
            mode,
            pids,
            phase: "cleanup",
            probes: pids.map((pid) => (isProcessAlive(pid) ? "live-or-zombie" : "ESRCH")),
          }),
        );
      }
    },
    10_000,
  );

  it.each([
    {
      name: "five duplicate short values",
      env: Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`FIXTURE_${i}_TOKEN`, "e"])),
      text: "e".repeat(32),
      expected: "[redacted]".repeat(32),
    },
    {
      name: "distinct values contained in the marker",
      env: { AUTH_TOKEN: "e", CLIENT_SECRET: "redacted" },
      text: "e redacted",
      expected: "[redacted] [redacted]",
    },
    {
      name: "overlapping values",
      env: { AUTH_TOKEN: "ab", CLIENT_SECRET: "bc" },
      text: "abc ab bc",
      expected: "[redacted] [redacted] [redacted]",
    },
    {
      name: "self-overlapping value",
      env: { AUTH_TOKEN: "aba" },
      text: "ababa",
      expected: "[redacted]",
    },
    {
      name: "literal regex punctuation",
      env: { AUTH_TOKEN: "a.*+[?](x)\\^$" },
      text: "a.*+[?](x)\\^$ | axxx",
      expected: "[redacted] | axxx",
    },
    {
      name: "original, normalized and JSON-escaped newline forms",
      env: { AUTH_TOKEN: 'left\r\nright\r"end' },
      text: ['left\r\nright\r"end', 'left\nright\n"end', 'left\\r\\nright\\r\\"end'].join(" | "),
      expected: "[redacted] | [redacted] | [redacted]",
    },
  ])("redacts original match regions once: $name", async ({ env, text, expected }) => {
    const { spawn, children } = createFakeSpawn();
    const infer = await createConfiguredNativeInfer("claude", { env }, { spawn });
    const outcome = infer(
      requestOf([{ role: "user", content: "hi" }]),
      "m",
      new AbortController().signal,
    );
    children[0].emitStdout(JSON.stringify({ type: "result", is_error: false, result: text }));
    children[0].fireClose();
    const result = await outcome;
    expect(result.length).toBe(expected.length);
    expect(result).toBe(expected);
  });

  it.each(["spawn", "parse", "stderr", "truncated"] as const)(
    "short duplicate secrets stay bounded in %s errors, stacks and logs",
    async (mode) => {
      const { spawn, children } = createFakeSpawn();
      const warn = vi.fn();
      const raw = "e".repeat(32);
      const env = Object.fromEntries(
        Array.from({ length: 5 }, (_, i) => [`FIXTURE_${i}_TOKEN`, "e"]),
      );
      const infer = createNativeInfer({
        env,
        logger: { warn },
        spec: {
          id: "short-secret",
          executable: "fixture",
          buildArgs: () => [],
          parseOutput: () => {
            if (mode === "parse") throw new Error(raw);
            return [];
          },
        },
        spawn:
          mode === "spawn"
            ? () => {
                throw new Error(raw, { cause: new Error(raw) });
              }
            : spawn,
      });
      const outcome = infer(
        requestOf([{ role: "user", content: "hi" }]),
        "m",
        new AbortController().signal,
      ).catch((error: Error) => error);
      if (mode !== "spawn") {
        if (mode === "parse") children[0].emitStdout("fixture\n");
        else children[0].emitStderr(mode === "stderr" ? raw : raw.repeat(300));
        children[0].fireClose(1);
      }
      const error = (await outcome) as Error;
      const prefix = "native infer exited 1: ".split("e").join("[redacted]");
      let expected = "[redacted]".repeat(32);
      if (mode === "stderr") expected = prefix + expected;
      if (mode === "truncated")
        expected =
          prefix + "provider diagnostic truncated".split("e").join("[redacted]") + " [redacted]";
      expect(error.message.length).toBe(expected.length);
      expect(error.message).toBe(expected);
      expect(error.stack?.startsWith(`Error: ${expected}\n`)).toBe(true);
      expect(error.stack!.length).toBeLessThan(20_000);
      expect(error.stack).not.toContain("[r[redacted]");
      expect(error.cause).toBeUndefined();
      for (const [record] of warn.mock.calls) {
        expect(record).toEqual({
          provider: "short-secret",
          stderr: "provider diagnostic suppressed",
        });
      }
    },
  );

  it("inspection failures and live members retain the slot after KILL; recovery clears timers", async () => {
    vi.useFakeTimers();
    try {
      const { spawn, children } = createFakeSpawn();
      const { signal, removeCalls } = createFakeSignal();
      let inspectionFails = true;
      let live = true;
      const resourcesAlive = vi.fn(() =>
        inspectionFails
          ? Promise.reject(new Error("inspection unavailable"))
          : Promise.resolve(live),
      );
      const service = createModelInvocationService({
        maxConcurrency: 1,
        defaultDeadlineMs: 10_000,
      });
      service.start({ id: "owned", model: "m" });
      const unbind = service.bindAbort("owned", () => {});
      let settled = false;
      const result = createNativeInfer({
        spec: getCommandRunnerProviderSpec("mir")!,
        spawn: (command, args, options) => ({
          ...spawn(command, args, options),
          resourcesAlive,
        }),
      })(requestOf([{ role: "user", content: "hi" }]), "m", signal).finally(() => {
        settled = true;
        unbind();
      });
      children[0].fireClose();
      await vi.advanceTimersByTimeAsync(5000);
      expect(settled).toBe(false);
      expect(children[0].killSignals).toEqual(["SIGTERM", "SIGKILL"]);
      expect(service.runningCount()).toBe(1);
      expect(removeCalls()).toBe(0);
      inspectionFails = false;
      await vi.advanceTimersByTimeAsync(50);
      expect(settled).toBe(false);
      expect(service.start({ id: "blocked", model: "m" }).ok).toBe(false);
      live = false;
      await vi.advanceTimersByTimeAsync(25);
      await expect(result).resolves.toBe("");
      service.complete("owned", "");
      expect(service.start({ id: "next", model: "m" }).ok).toBe(true);
      expect(removeCalls()).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
      const calls = resourcesAlive.mock.calls.length;
      await vi.advanceTimersByTimeAsync(5000);
      expect(resourcesAlive).toHaveBeenCalledTimes(calls);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["cancel", "close"] as const)(
    "真实包装器先退出（%s）仍等待忽略 TERM 的后代回收后释放槽",
    async (mode) => {
      const pids: number[] = [];
      const controller = new AbortController();
      const service = createModelInvocationService({
        maxConcurrency: 1,
        defaultDeadlineMs: 10_000,
      });
      service.start({ id: "owned", model: "m" });
      const unbind = service.bindAbort("owned", () => controller.abort());
      const descendant = `
        process.on("SIGTERM", () => {});
        console.log(process.pid);
        setInterval(() => {}, 1000);
      `;
      const script = `
        const { spawn } = require("node:child_process");
        console.error(process.pid);
        const child = spawn(process.execPath, ["-e", ${JSON.stringify(descendant)}],
          { stdio: ["ignore", "pipe", "ignore"] });
        child.stdout.once("data", chunk => {
          console.error(String(chunk).trim());
          child.unref();
          child.stdout.destroy();
          ${mode === "close" ? "process.exit(0);" : ""}
        });
        setInterval(() => {}, 1000);
      `;
      const infer = createNativeInfer({
        spec: {
          id: "early-wrapper-exit",
          executable: process.execPath,
          buildArgs: () => ["-e", script],
          parseOutput: () => [],
        },
        logger: {
          warn: (record: unknown) => {
            pids.push(
              ...(record as { stderr: string }).stderr.split(/\s+/).map(Number).filter(Boolean),
            );
          },
        },
      });
      let settled = false;
      const result = infer(
        requestOf([{ role: "user", content: "hi" }]),
        "m",
        controller.signal,
      ).finally(() => {
        settled = true;
        unbind();
      });
      const outcome = result.then(
        () => "completed",
        () => "aborted",
      );
      try {
        await vi.waitFor(() => expect(pids).toHaveLength(2), { timeout: 2000 });
        console.info(JSON.stringify({ boundary: mode, pids, phase: "ready" }));
        if (mode === "cancel") service.cancel("owned");
        await vi.waitFor(() => expect(isProcessAlive(pids[0])).toBe(false));
        expect(isProcessAlive(pids[1])).toBe(true);
        expect(settled).toBe(false);
        console.info(
          JSON.stringify({
            boundary: mode,
            pids,
            wrapperAlive: false,
            descendantAlive: true,
            settled,
          }),
        );
        expect(service.start({ id: "blocked", model: "m" })).toEqual({
          ok: false,
          reason: "concurrency-limit",
        });
        await vi.waitFor(() => expect(settled).toBe(true), { timeout: 2500 });
        expect(pids.some(isProcessAlive)).toBe(false);
        console.info(
          JSON.stringify({
            boundary: mode,
            pids,
            phase: "reclaimed",
            alive: pids.map(isProcessAlive),
          }),
        );
        expect(await outcome).toBe(mode === "cancel" ? "aborted" : "completed");
        if (mode === "close") service.complete("owned", "");
        expect(service.start({ id: "next", model: "m" }).ok).toBe(true);
      } finally {
        controller.abort();
        for (const pid of pids) {
          try {
            process.kill(pid, "SIGKILL");
          } catch {}
        }
        await outcome;
        unbind();
      }
    },
  );

  it("真实 Node error 早于 close 时仍保留 KILL 和并发槽", async () => {
    const controller = new AbortController();
    const service = createModelInvocationService({ maxConcurrency: 1, defaultDeadlineMs: 10_000 });
    service.start({ id: "owned", model: "m" });
    const unbind = service.bindAbort("owned", () => controller.abort());
    let child: ReturnType<typeof nodeSpawn> | undefined;
    let ready = false;
    const infer = createNativeInfer({
      spec: {
        id: "error-before-close",
        executable: process.execPath,
        buildArgs: () => [
          "-e",
          `process.on("SIGTERM", () => {}); console.log("ready"); setInterval(() => {}, 1000);`,
        ],
        parseOutput: () => [],
      },
      spawn: (command, args, options) => {
        child = nodeSpawn(command, args, { cwd: options.cwd, stdio: ["ignore", "pipe", "pipe"] });
        child.stdout!.setEncoding("utf8");
        child.stderr!.setEncoding("utf8");
        child.stdout!.on("data", () => {
          ready = true;
        });
        return child as unknown as ChildProcessLike;
      },
    });
    let settled = false;
    const result = infer(
      requestOf([{ role: "user", content: "hi" }]),
      "m",
      controller.signal,
    ).finally(() => {
      settled = true;
      unbind();
    });
    const outcome = result.then(
      () => null,
      (error) => error,
    );
    try {
      await vi.waitFor(() => expect(ready).toBe(true));
      console.info(
        JSON.stringify({ boundary: "error-before-close", pid: child!.pid, phase: "ready" }),
      );
      child!.emit("error", new Error("transport error"));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(settled).toBe(false);
      expect(service.start({ id: "blocked", model: "m" }).ok).toBe(false);
      await vi.waitFor(() => expect(settled).toBe(true), { timeout: 2500 });
      expect((await outcome).message).toBe("transport error");
      expect(isProcessAlive(child!.pid!)).toBe(false);
      console.info(
        JSON.stringify({
          boundary: "error-before-close",
          pid: child!.pid,
          phase: "reclaimed",
          alive: false,
        }),
      );
      service.fail("owned", "transport error");
      expect(service.start({ id: "next", model: "m" }).ok).toBe(true);
    } finally {
      child?.kill("SIGKILL");
      await outcome;
      unbind();
    }
  });

  it("真实 spawn 失败无 pid 时有限收敛", async () => {
    const infer = createNativeInfer({
      spec: {
        id: "missing",
        executable: "/b17/nonexistent/executable",
        buildArgs: () => [],
        parseOutput: () => [],
      },
    });
    await expect(
      infer(requestOf([{ role: "user", content: "hi" }]), "m", new AbortController().signal),
    ).rejects.toThrow("ENOENT");
  });

  it.each(["spawn", "json", "success", "stream"] as const)(
    "%s 的返回/错误（含 stack/cause）统一过滤 Host secret/token/api-key",
    async (mode) => {
      const env = {
        AUTH_TOKEN: "b17-private-token",
        CLIENT_SECRET: "b17-private-secret",
        "API-KEY": "b17-private-key",
      };
      const raw = Object.values(env).join(" ");
      const { spawn, children } = createFakeSpawn();
      const original = new Error(raw, { cause: new Error(raw) });
      const infer = await createConfiguredNativeInfer(
        "claude",
        { env },
        {
          spawn:
            mode === "spawn"
              ? () => {
                  throw original;
                }
              : spawn,
        },
      );
      const runner =
        mode === "stream"
          ? createNativeInfer({ spec: getCommandRunnerProviderSpec("mir")!, spawn, env })
          : infer;
      const result = runner(
        requestOf([{ role: "user", content: "hi" }]),
        "m",
        new AbortController().signal,
      );
      const outcome = result.then(
        (text) => ({ text }),
        (error) => ({ error }),
      );
      if (mode !== "spawn") {
        const output =
          mode === "success"
            ? JSON.stringify({ type: "result", is_error: false, result: raw })
            : raw;
        for (let index = 0; index < output.length; index += 3)
          children[0].emitStdout(output.slice(index, index + 3));
        children[0].fireClose();
      }
      const value = await outcome;
      const visible =
        "error" in value
          ? `${String(value.error)} ${value.error.stack} ${String(value.error.cause)}`
          : value.text;
      for (const secret of Object.values(env)) expect(visible).not.toContain(secret);
      if (mode === "json") {
        expect(visible).not.toContain("b17-privat");
        expect(visible).toContain("native infer output is not valid JSON");
      } else {
        expect(visible).toContain("[redacted]");
      }
      if ("error" in value) {
        expect(value.error).not.toBe(original);
        expect(value.error.cause).toBeUndefined();
      }
    },
  );

  it("abort 后 error 不撤销 KILL，close 前不 settle", async () => {
    vi.useFakeTimers();
    try {
      const { spawn, children } = createFakeSpawn();
      const controller = new AbortController();
      let settled = false;
      const result = createNativeInfer({ spec: getCommandRunnerProviderSpec("mir")!, spawn })(
        requestOf([{ role: "user", content: "hi" }]),
        "m",
        controller.signal,
      ).finally(() => {
        settled = true;
      });
      const outcome = result.catch((error) => error);
      controller.abort();
      children[0].fireError(new Error("early error"));
      await vi.advanceTimersByTimeAsync(1000);
      expect(settled).toBe(false);
      expect(children[0].killSignals).toEqual(["SIGTERM", "SIGKILL"]);
      children[0].fireClose(null, "SIGKILL");
      expect((await outcome).message).toBe("native infer aborted");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("真实包装器及其子进程忽略 TERM 后都被 KILL 回收", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "b17-native-process-"));
    const pids: number[] = [];
    const controller = new AbortController();
    const childScript = `process.on("SIGTERM", () => {}); console.error(process.pid); setInterval(() => {}, 1000);`;
    const script = `
      const { spawn } = require("node:child_process");
      process.on("SIGTERM", () => {});
      console.error(process.pid);
      spawn(process.execPath, ["-e", ${JSON.stringify(childScript)}], { stdio: ["ignore", "inherit", "inherit"] });
      setInterval(() => {}, 1000);
    `;
    const infer = createNativeInfer({
      spec: {
        id: "process-fixture",
        executable: process.execPath,
        buildArgs: () => ["-e", script],
        parseOutput: () => [],
      },
      cwd,
      logger: {
        warn: (record: unknown) => {
          const stderr = (record as { stderr: string }).stderr;
          pids.push(
            ...stderr
              .split(/\s+/)
              .map(Number)
              .filter((pid) => pid > 0),
          );
        },
      },
    });
    const result = infer(requestOf([{ role: "user", content: "hi" }]), "m", controller.signal);
    const rejected = expect(result).rejects.toThrow("native infer aborted");
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await vi.waitFor(() => expect(pids).toHaveLength(2), { timeout: 2000 });
      console.info(JSON.stringify({ boundary: "term-resistant-group", pids, phase: "ready" }));
      controller.abort();
      await Promise.race([
        rejected,
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error("process group not reclaimed")), 2500);
        }),
      ]);
      await vi.waitFor(() => {
        expect(pids.some(isProcessAlive)).toBe(false);
      });
    } finally {
      clearTimeout(timeout);
      controller.abort();
      for (const pid of pids) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
      }
      await result.catch(() => {});
      await vi.waitFor(() => expect(pids.some(isProcessAlive)).toBe(false));
      console.info(
        JSON.stringify({
          boundary: "term-resistant-group",
          pids,
          phase: "cleanup",
          probes: pids.map((pid) => (isProcessAlive(pid) ? "live-or-zombie" : "ESRCH")),
        }),
      );
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("Claude 客户端正文即使以 CLI flag 开头也只能作为文本", async () => {
    const { spawn, children } = createFakeSpawn();
    const infer = await createConfiguredNativeInfer("claude", undefined, { spawn });
    const result = infer(
      requestOf([{ role: "user", content: "--tools=default" }]),
      "m",
      new AbortController().signal,
    );
    expect(children[0].args.slice(-2)).toEqual(["--", "--tools=default"]);
    children[0].emitStdout(JSON.stringify({ type: "result", is_error: false, result: "answer" }));
    children[0].fireClose();
    await result;
  });
  it("stderr 和失败回执不打印 Host provider 凭证", async () => {
    const { spawn, children } = createFakeSpawn();
    const warn = vi.fn();
    const infer = await createConfiguredNativeInfer(
      "claude",
      {
        env: { ANTHROPIC_AUTH_TOKEN: "private-test-token" },
      },
      { spawn, logger: { warn } },
    );
    const result = infer(
      requestOf([{ role: "user", content: "hi" }]),
      "m",
      new AbortController().signal,
    );
    children[0].emitStderr("authentication private-test-token failed");
    children[0].fireClose(1);
    await expect(result).rejects.toThrow("[redacted]");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("private-test-token");
  });

  it("分块 stderr 的凭证也不能泄露到失败回执", async () => {
    const { spawn, children } = createFakeSpawn();
    const infer = await createConfiguredNativeInfer(
      "claude",
      {
        env: { ANTHROPIC_AUTH_TOKEN: "private-test-token" },
      },
      { spawn },
    );
    const result = infer(
      requestOf([{ role: "user", content: "hi" }]),
      "m",
      new AbortController().signal,
    );
    children[0].emitStderr("authentication private-");
    children[0].emitStderr("test-token failed");
    children[0].fireClose(1);
    await expect(result).rejects.toThrow("[redacted]");
  });

  it("有界 stderr 截断不能泄露被截断的凭证尾片段", async () => {
    const { spawn, children } = createFakeSpawn();
    const warn = vi.fn();
    const secret = `b17-credentials-${"x".repeat(128)}`;
    const infer = await createConfiguredNativeInfer(
      "claude",
      { env: { CLIENT_SECRET: secret } },
      { spawn, logger: { warn } },
    );
    const result = infer(
      requestOf([{ role: "user", content: "hi" }]),
      "m",
      new AbortController().signal,
    );
    const outcome = result.catch((error) => error);
    const diagnostic = secret.repeat(100);
    for (let index = 0; index < diagnostic.length; index += 31) {
      children[0].emitStderr(diagnostic.slice(index, index + 31));
    }
    children[0].fireClose(1);
    const error = await outcome;
    const visible = `${error.message} ${error.stack} ${JSON.stringify(warn.mock.calls)}`;
    expect(visible).not.toContain("xxxxxxxx");
    expect(visible).not.toContain("b17-credentials");
    expect(visible).toContain("[redacted]");
  });

  it("Claude 使用 Host command/env，硬禁用工具/MCP/设置且保留既有消息映射", async () => {
    const { spawn, children } = createFakeSpawn();
    const infer = await createConfiguredNativeInfer(
      "claude",
      {
        command: { mode: "replace", argv: ["/opt/configured-claude", "--effort", "low"] },
        env: {
          ANTHROPIC_BASE_URL: "https://gateway.invalid",
          ANTHROPIC_AUTH_TOKEN: "private-test",
          PATH: "/opt/bin",
        },
      },
      { spawn },
    );
    const result = infer(
      requestOf([
        { role: "system", content: "system" },
        { role: "assistant", content: "past" },
        { role: "user", content: "now" },
      ]),
      "explicit-model",
      new AbortController().signal,
    );
    expect(children[0].command).toBe("/opt/configured-claude");
    expect(children[0].args.slice(0, 2)).toEqual(["--effort", "low"]);
    for (const [flag, value] of [
      ["--tools", ""],
      ["--mcp-config", '{"mcpServers":{}}'],
      ["--setting-sources", ""],
      ["--system-prompt", ""],
      ["--model", "explicit-model"],
      ["--output-format", "json"],
    ]) {
      expect(children[0].args[children[0].args.indexOf(flag) + 1]).toBe(value);
    }
    for (const flag of [
      "--print",
      "--strict-mcp-config",
      "--no-session-persistence",
      "--disable-slash-commands",
      "--safe-mode",
      "--no-chrome",
    ]) {
      expect(children[0].args).toContain(flag);
    }
    expect(children[0].args.at(-1)).toBe("system\n\npast\n\nnow");
    expect(children[0].options.env).toMatchObject({
      ANTHROPIC_BASE_URL: "https://gateway.invalid",
      ANTHROPIC_AUTH_TOKEN: "private-test",
      PATH: "/opt/bin",
    });
    expect(children[0].options.env).not.toHaveProperty("CLAUDECODE");
    children[0].emitStdout(JSON.stringify({ type: "result", is_error: false, result: "answer" }));
    children[0].fireClose();
    await expect(result).resolves.toBe("answer");
  });

  it("Claude JSON error 即使退出 0 也不能当成功回答", async () => {
    const { spawn, children } = createFakeSpawn();
    const infer = await createConfiguredNativeInfer("claude", undefined, { spawn });
    const result = infer(
      requestOf([{ role: "user", content: "hi" }]),
      "m",
      new AbortController().signal,
    );
    children[0].emitStdout(JSON.stringify({ type: "result", is_error: true, result: "API Error" }));
    children[0].fireClose();
    await expect(result).rejects.toThrow("Claude native inference failed");
  });

  it.each(["", "not JSON", '{"type":"result","is_error":false}'])(
    "Claude 缺失有效最终结果不静默成功：%s",
    async (output) => {
      const { spawn, children } = createFakeSpawn();
      const infer = await createConfiguredNativeInfer("claude", undefined, { spawn });
      const result = infer(
        requestOf([{ role: "user", content: "hi" }]),
        "m",
        new AbortController().signal,
      );
      children[0].emitStdout(output);
      children[0].fireClose();
      await expect(result).rejects.toThrow();
    },
  );

  it("未支持的 provider 不 spawn", async () => {
    const { spawn, children } = createFakeSpawn();
    const infer = await createConfiguredNativeInfer("unsupported", undefined, { spawn });
    await expect(
      infer(requestOf([{ role: "user", content: "hi" }]), "m", new AbortController().signal),
    ).rejects.toThrow("not a supported no-tool provider");
    expect(children).toHaveLength(0);
  });

  it("Host 命令携带自定义 MCP 时拒绝而不泄入模型 API", async () => {
    const { spawn, children } = createFakeSpawn();
    const infer = await createConfiguredNativeInfer(
      "claude",
      {
        command: { mode: "replace", argv: ["claude", "--mcp-config", "private.json"] },
      },
      { spawn },
    );
    await expect(
      infer(requestOf([{ role: "user", content: "hi" }]), "m", new AbortController().signal),
    ).rejects.toThrow("not a supported no-tool provider");
    expect(children).toHaveLength(0);
  });
  it("mir（promptFlag:-p）prompt 映射为全部消息文本 \n\n 拼接，args 前缀 -p", async () => {
    const { spawn, children } = createFakeSpawn();
    const spec = getCommandRunnerProviderSpec("mir");
    expect(spec).toBeDefined();
    const infer = createNativeInfer({ spec: spec as NonNullable<typeof spec>, spawn });

    const resultPromise = infer(
      requestOf([
        { role: "system", content: "you are helpful" },
        { role: "user", content: "hi" },
        { role: "assistant", content: "hello" },
      ]),
      "gpt-4-real",
      new AbortController().signal,
    );

    await vi.waitFor(() => expect(children).toHaveLength(1));
    expect(children[0].command).toBe("mircli");
    expect(children[0].args).toEqual([
      "-p",
      "you are helpful\n\nhi\n\nhello",
      "--output-format",
      "text",
      "-y",
    ]);

    children[0].emitStdout("answer\n");
    children[0].fireClose();
    await expect(resultPromise).resolves.toBe("answer");
  });

  it("mojo（无 promptFlag）prompt 作为最后一个位置参数，model 经 buildArgs 透传", async () => {
    const { spawn, children } = createFakeSpawn();
    const spec = getCommandRunnerProviderSpec("mojo");
    expect(spec).toBeDefined();
    const infer = createNativeInfer({ spec: spec as NonNullable<typeof spec>, spawn });

    const resultPromise = infer(
      requestOf([{ role: "user", content: "hello" }]),
      "gpt-4-real",
      new AbortController().signal,
    );

    await vi.waitFor(() => expect(children).toHaveLength(1));
    expect(children[0].command).toBe("mojo");
    expect(children[0].args).toEqual([
      "-p",
      "--output-format",
      "stream-json",
      "--include-partial",
      "--model",
      "gpt-4-real",
      "hello",
    ]);

    children[0].fireClose();
    await resultPromise;
  });

  it("stdout 归一化换行并按 parseOutput 累积为最终字符串（trim）", async () => {
    const { spawn, children } = createFakeSpawn();
    const spec = getCommandRunnerProviderSpec("mir");
    expect(spec).toBeDefined();
    const infer = createNativeInfer({ spec: spec as NonNullable<typeof spec>, spawn });

    const resultPromise = infer(
      requestOf([{ role: "user", content: "hi" }]),
      "gpt-4-real",
      new AbortController().signal,
    );

    await vi.waitFor(() => expect(children).toHaveLength(1));
    children[0].emitStdout("first\n");
    children[0].emitStdout("second\r\nthird\n");
    children[0].fireClose();
    await expect(resultPromise).resolves.toBe("first\nsecond\nthird");
  });

  it("stderr 仅 trim 后告警，不进结果", async () => {
    const { spawn, children } = createFakeSpawn();
    const spec = getCommandRunnerProviderSpec("mir");
    expect(spec).toBeDefined();
    const warn = vi.fn();
    const infer = createNativeInfer({
      spec: spec as NonNullable<typeof spec>,
      spawn,
      logger: { warn },
    });

    const resultPromise = infer(
      requestOf([{ role: "user", content: "hi" }]),
      "gpt-4-real",
      new AbortController().signal,
    );

    await vi.waitFor(() => expect(children).toHaveLength(1));
    children[0].emitStderr("  some noise  \n");
    children[0].emitStdout("ok\n");
    children[0].fireClose();

    await expect(resultPromise).resolves.toBe("ok");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toEqual({ provider: "mir", stderr: "some noise" });
  });

  it("abort kill SIGTERM 并 reject（不 resolve 部分文本）", async () => {
    const { spawn, children } = createFakeSpawn();
    const spec = getCommandRunnerProviderSpec("mir");
    expect(spec).toBeDefined();
    const infer = createNativeInfer({ spec: spec as NonNullable<typeof spec>, spawn });
    const { signal, fireAbort } = createFakeSignal();

    const resultPromise = infer(requestOf([{ role: "user", content: "hi" }]), "gpt-4-real", signal);

    await vi.waitFor(() => expect(children).toHaveLength(1));
    children[0].emitStdout("partial text\n");
    fireAbort();
    children[0].fireClose(null, "SIGTERM");

    await expect(resultPromise).rejects.toThrow("native infer aborted");
    expect(children[0].killSignals).toContain("SIGTERM");
  });

  it("预 aborted 不创建推理子进程", async () => {
    const { spawn, children } = createFakeSpawn();
    const spec = getCommandRunnerProviderSpec("mir")!;
    const controller = new AbortController();
    controller.abort();
    await expect(
      createNativeInfer({ spec, spawn })(
        requestOf([{ role: "user", content: "hi" }]),
        "m",
        controller.signal,
      ),
    ).rejects.toThrow("native infer aborted");
    expect(children).toHaveLength(0);
  });

  it("非零退出拒绝成功 stdout 并保留 stderr 错误", async () => {
    const { spawn, children } = createFakeSpawn();
    const infer = createNativeInfer({ spec: getCommandRunnerProviderSpec("mir")!, spawn });
    const result = infer(
      requestOf([{ role: "user", content: "hi" }]),
      "m",
      new AbortController().signal,
    );
    children[0].emitStdout("partial answer");
    children[0].emitStderr("authentication failed");
    children[0].fireClose(1);
    await expect(result).rejects.toThrow("authentication failed");
  });

  it("被信号终止不能返回部分文本为成功", async () => {
    const { spawn, children } = createFakeSpawn();
    const infer = createNativeInfer({ spec: getCommandRunnerProviderSpec("mir")!, spawn });
    const result = infer(
      requestOf([{ role: "user", content: "hi" }]),
      "m",
      new AbortController().signal,
    );
    children[0].emitStdout("partial answer");
    children[0].fireClose(null, "SIGKILL");
    await expect(result).rejects.toThrow("SIGKILL");
  });

  it("TERM 未退出时有限升级 KILL，等待 close 再结束推理", async () => {
    vi.useFakeTimers();
    try {
      const { spawn, children } = createFakeSpawn();
      const controller = new AbortController();
      const infer = createNativeInfer({ spec: getCommandRunnerProviderSpec("mir")!, spawn });
      const result = infer(requestOf([{ role: "user", content: "hi" }]), "m", controller.signal);
      const rejected = expect(result).rejects.toThrow("native infer aborted");
      controller.abort();
      expect(children[0].killSignals).toEqual(["SIGTERM"]);
      await vi.advanceTimersByTimeAsync(1000);
      expect(children[0].killSignals).toEqual(["SIGTERM", "SIGKILL"]);
      children[0].fireClose(null, "SIGKILL");
      await rejected;
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("TERM 已退出不再发送 KILL，移除回收定时器", async () => {
    vi.useFakeTimers();
    try {
      const { spawn, children } = createFakeSpawn();
      const controller = new AbortController();
      const infer = createNativeInfer({ spec: getCommandRunnerProviderSpec("mir")!, spawn });
      const result = infer(requestOf([{ role: "user", content: "hi" }]), "m", controller.signal);
      const rejected = expect(result).rejects.toThrow("native infer aborted");
      controller.abort();
      children[0].fireClose(null, "SIGTERM");
      await rejected;
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(1000);
      expect(children[0].killSignals).toEqual(["SIGTERM"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("close 正常完成 → resolve 且移除 abort 监听", async () => {
    const { spawn, children } = createFakeSpawn();
    const spec = getCommandRunnerProviderSpec("mir");
    expect(spec).toBeDefined();
    const infer = createNativeInfer({ spec: spec as NonNullable<typeof spec>, spawn });
    const { signal, removeCalls } = createFakeSignal();

    const resultPromise = infer(requestOf([{ role: "user", content: "hi" }]), "gpt-4-real", signal);

    await vi.waitFor(() => expect(children).toHaveLength(1));
    children[0].emitStdout("done\n");
    children[0].fireClose();

    await expect(resultPromise).resolves.toBe("done");
    expect(removeCalls()).toBe(1);
  });

  it("spawn 同步抛错 → reject", async () => {
    const spec = getCommandRunnerProviderSpec("mir");
    expect(spec).toBeDefined();
    const spawn: SpawnFn = () => {
      throw new Error("ENOENT");
    };
    const infer = createNativeInfer({ spec: spec as NonNullable<typeof spec>, spawn });

    await expect(
      infer(
        requestOf([{ role: "user", content: "hi" }]),
        "gpt-4-real",
        new AbortController().signal,
      ),
    ).rejects.toThrow("ENOENT");
  });

  it("error 事件 → reject", async () => {
    const { spawn, children } = createFakeSpawn();
    const spec = getCommandRunnerProviderSpec("mir");
    expect(spec).toBeDefined();
    const infer = createNativeInfer({ spec: spec as NonNullable<typeof spec>, spawn });

    const resultPromise = infer(
      requestOf([{ role: "user", content: "hi" }]),
      "gpt-4-real",
      new AbortController().signal,
    );

    await vi.waitFor(() => expect(children).toHaveLength(1));
    children[0].fireError(new Error("spawn error"));
    children[0].fireClose(1);
    await expect(resultPromise).rejects.toThrow("spawn error");
  });

  it("mojo final 经 reduceFinal 只回 result 文本（忽略 text_delta）", async () => {
    const { spawn, children } = createFakeSpawn();
    const spec = getCommandRunnerProviderSpec("mojo");
    expect(spec).toBeDefined();
    const infer = createNativeInfer({ spec: spec as NonNullable<typeof spec>, spawn });

    const resultPromise = infer(
      requestOf([{ role: "user", content: "hi" }]),
      "gpt-4-real",
      new AbortController().signal,
    );

    await vi.waitFor(() => expect(children).toHaveLength(1));
    children[0].emitStdout(JSON.stringify({ type: "text_delta", text: "thinking..." }) + "\n");
    children[0].emitStdout(
      JSON.stringify({ type: "result", status: "ok", result: "Final answer" }) + "\n",
    );
    children[0].fireClose();

    await expect(resultPromise).resolves.toBe("Final answer");
  });

  it("dsh final 经 reduceFinal 只回最后一条 assistant/message（block 无分隔）", async () => {
    const { spawn, children } = createFakeSpawn();
    const spec = getCommandRunnerProviderSpec("dsh");
    expect(spec).toBeDefined();
    const infer = createNativeInfer({ spec: spec as NonNullable<typeof spec>, spawn });

    const resultPromise = infer(
      requestOf([{ role: "user", content: "hi" }]),
      "gpt-4-real",
      new AbortController().signal,
    );

    const event = (text: string): string =>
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

    await vi.waitFor(() => expect(children).toHaveLength(1));
    children[0].emitStdout(event("first step") + "\n");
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

    await expect(resultPromise).resolves.toBe("abcd");
  });

  it("zeroInjection=true → spawn env 传空对象；false → 不传 env", async () => {
    const { spawn, children } = createFakeSpawn();
    const spec = getCommandRunnerProviderSpec("mir");
    expect(spec).toBeDefined();
    const request = requestOf([{ role: "user", content: "hi" }]);

    const zeroInfer = createNativeInfer({
      spec: spec as NonNullable<typeof spec>,
      spawn,
      executionProfile: { zeroInjection: true },
    });
    const zeroResult = zeroInfer(request, "gpt-4-real", new AbortController().signal);
    await vi.waitFor(() => expect(children).toHaveLength(1));
    expect(children[0].options.env).toEqual({});
    children[0].fireClose();
    await zeroResult;

    const normalInfer = createNativeInfer({ spec: spec as NonNullable<typeof spec>, spawn });
    const normalResult = normalInfer(request, "gpt-4-real", new AbortController().signal);
    await vi.waitFor(() => expect(children).toHaveLength(2));
    expect(children[1].options.env).toBeUndefined();
    children[1].fireClose();
    await normalResult;
  });
});
