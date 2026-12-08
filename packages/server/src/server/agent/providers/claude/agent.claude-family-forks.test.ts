import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ChildProcess } from "node:child_process";
import type { Options, Query } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, test, vi } from "vitest";

import type { AgentStreamEvent } from "../../agent-sdk-types.js";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import * as spawnUtils from "../../../../utils/spawn.js";
import { buildProviderRegistry } from "../../provider-registry.js";
import { ClaudeAgentClient } from "./agent.js";
import type { ClaudeQueryInput } from "./query.js";

function createQueryMock(events: unknown[] = []): {
  queryMock: Query;
  launches: Array<{ options: Options }>;
  queryFactory: (input: ClaudeQueryInput) => Query;
} {
  let index = 0;
  const queryMock = {
    next: vi.fn(async () =>
      index < events.length
        ? { done: false, value: events[index++] }
        : { done: true, value: undefined },
    ),
    return: vi.fn(async () => ({ done: true, value: undefined })),
    interrupt: vi.fn(async () => undefined),
    close: vi.fn(() => undefined),
    setPermissionMode: vi.fn(async () => undefined),
    setModel: vi.fn(async () => undefined),
    applyFlagSettings: vi.fn(async () => undefined),
    getContextUsage: vi.fn(async () => undefined),
    supportedModels: vi.fn(async () => []),
    supportedCommands: vi.fn(async () => []),
    rewindFiles: vi.fn(async () => ({ canRewind: true })),
    [Symbol.asyncIterator]() {
      return this;
    },
  } as unknown as Query;
  const launches: Array<{ options: Options }> = [];
  const queryFactory = vi.fn((input: ClaudeQueryInput) => {
    launches.push(input);
    return queryMock;
  });
  return { queryMock, launches, queryFactory };
}

function createChildProcessStub(): ChildProcess {
  const child = new EventEmitter() as ChildProcess;
  child.stderr = new EventEmitter() as ChildProcess["stderr"];
  // Report the child as already exited so session.close() skips the tree-kill
  // cleanup against the synthetic process stub.
  child.exitCode = 0;
  return child;
}

const logger = createTestLogger();
const originalRelayConfigDir = process.env.RELAY_CONFIG_DIR;

afterEach(() => {
  vi.restoreAllMocks();
  if (originalRelayConfigDir === undefined) {
    delete process.env.RELAY_CONFIG_DIR;
  } else {
    process.env.RELAY_CONFIG_DIR = originalRelayConfigDir;
  }
});

interface ForkFixtureSideChannel {
  argvFile?: string;
  configDirFile?: string;
}

function shSingleQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * Writes a fake fork binary that emits a minimal Claude Code stream-json
 * transcript (NDJSON) on stdout: one system init, one assistant message, and a
 * terminal result. The optional side channel captures the argv and
 * CLAUDE_CONFIG_DIR the process was launched with so tests can assert the fork
 * launch contract without mocking spawn.
 *
 * Boundary: this fixture does not implement the SDK control protocol
 * (control_request/control_response), so it is driven through the SDK's
 * `spawnClaudeCodeProcess` override and its stdout is parsed directly with the
 * same line-delimited JSON shape the SDK consumes. It covers "parse one
 * message + terminal result"; cancel is covered separately by interrupting a
 * streaming query mock.
 */
function writeForkBinary(
  root: string,
  name: string,
  sideChannel: ForkFixtureSideChannel = {},
): string {
  const binDir = path.join(root, "bin");
  fs.mkdirSync(binDir, { recursive: true });
  const bin = path.join(binDir, name);
  const argvDump = sideChannel.argvFile
    ? `printf '%s\\n' "$@" > ${shSingleQuote(sideChannel.argvFile)}\n`
    : "";
  const configDirDump = sideChannel.configDirFile
    ? `printf '%s' "\${CLAUDE_CONFIG_DIR:-}" > ${shSingleQuote(sideChannel.configDirFile)}\n`
    : "";
  const script = [
    "#!/bin/sh",
    `if [ "$1" = "--version" ]; then echo "paseo-${name}-fixture 1.0.0"; exit 0; fi`,
    argvDump,
    configDirDump,
    `printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${name}-fixture-session","permissionMode":"default","model":"fixture-model"}'`,
    `printf '%s\\n' '{"type":"assistant","message":{"id":"msg-1","role":"assistant","content":[{"type":"text","text":"hello from ${name} fixture"}]},"session_id":"${name}-fixture-session"}'`,
    `printf '%s\\n' '{"type":"result","subtype":"success","result":"hello from ${name} fixture","session_id":"${name}-fixture-session","total_cost_usd":0,"usage":{"input_tokens":1,"output_tokens":1}}'`,
    "exit 0",
    "",
  ].join("\n");
  fs.writeFileSync(bin, script);
  fs.chmodSync(bin, 0o755);
  return bin;
}

function collectChildOutput(
  child: ChildProcess,
): Promise<{ stdout: string; exitCode: number | null }> {
  return new Promise((resolve, reject) => {
    let stdout = "";
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.once("error", reject);
    child.once("close", () => resolve({ stdout, exitCode: child.exitCode ?? null }));
  });
}

function createStreamingQueryMock(): {
  queryFactory: (input: ClaudeQueryInput) => Query;
  queryMock: Query;
  interrupt: ReturnType<typeof vi.fn>;
} {
  let endStream: (() => void) | null = null;
  const streamEnded = new Promise<void>((resolve) => {
    endStream = resolve;
  });
  const interrupt = vi.fn(async () => endStream?.());
  const queryMock = {
    next: vi.fn(async () => {
      await streamEnded;
      return { done: true, value: undefined };
    }),
    return: vi.fn(async () => {
      endStream?.();
      return { done: true, value: undefined };
    }),
    interrupt,
    close: vi.fn(() => undefined),
    setPermissionMode: vi.fn(async () => undefined),
    setModel: vi.fn(async () => undefined),
    applyFlagSettings: vi.fn(async () => undefined),
    getContextUsage: vi.fn(async () => undefined),
    supportedModels: vi.fn(async () => []),
    supportedCommands: vi.fn(async () => []),
    rewindFiles: vi.fn(async () => ({ canRewind: true })),
    [Symbol.asyncIterator]() {
      return this;
    },
  } as unknown as Query;
  const queryFactory = vi.fn(() => queryMock);
  return { queryFactory, queryMock, interrupt };
}

async function ensureQuery(session: unknown): Promise<void> {
  await (
    session as {
      ensureQuery(): Promise<unknown>;
    }
  ).ensureQuery();
}

describe("claude-family-fork availability", () => {
  test("reports not installed when the fork binary is missing", async () => {
    const seed = new ClaudeAgentClient({ logger, customProvider: { id: "seed" } });
    await expect(seed.isAvailable()).resolves.toBe(false);

    const relay = new ClaudeAgentClient({ logger, customProvider: { id: "relay" } });
    await expect(relay.isAvailable()).resolves.toBe(false);
  });

  test("reports genius as unsupported even before checking the binary", async () => {
    const genius = new ClaudeAgentClient({ logger, customProvider: { id: "genius" } });
    await expect(genius.isAvailable()).resolves.toBe(false);
    const diagnostic = await genius.getDiagnostic();
    expect(diagnostic.diagnostic).toContain("--append-system-prompt");
  });

  test("createSession and resumeSession refuse to launch genius", async () => {
    const genius = new ClaudeAgentClient({ logger, customProvider: { id: "genius" } });
    await expect(genius.createSession({ provider: "claude", cwd: process.cwd() })).rejects.toThrow(
      /unsupported/,
    );
    await expect(
      genius.resumeSession({
        provider: "claude",
        sessionId: "session-1",
        metadata: { provider: "claude", cwd: process.cwd() },
      }),
    ).rejects.toThrow(/unsupported/);
  });
});

describe("claude-family-fork session launch", () => {
  test("resolves the seed binary and pins CLAUDE_CONFIG_DIR to its data dir", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "paseo-seed-session-"));
    const bin = writeForkBinary(root, "seed");
    const { queryFactory, launches } = createQueryMock();
    const client = new ClaudeAgentClient({
      logger,
      customProvider: { id: "seed" },
      resolveBinary: async () => bin,
      queryFactory,
    });

    const session = await client.createSession({ provider: "claude", cwd: process.cwd() });
    try {
      await ensureQuery(session);
      expect(launches).toHaveLength(1);
      expect(launches[0]?.options.pathToClaudeCodeExecutable).toBe(bin);
      expect(launches[0]?.options.env?.CLAUDE_CONFIG_DIR).toBe(
        path.join(fs.realpathSync(root), ".claude-runtime"),
      );
    } finally {
      await session.close();
    }
  });

  test("pins CLAUDE_CONFIG_DIR to RELAY_CONFIG_DIR for relay", async () => {
    process.env.RELAY_CONFIG_DIR = "/custom/relay";
    const { queryFactory, launches } = createQueryMock();
    const client = new ClaudeAgentClient({
      logger,
      customProvider: { id: "relay" },
      resolveBinary: async () => "/fake/relay",
      queryFactory,
    });

    const session = await client.createSession({ provider: "claude", cwd: process.cwd() });
    try {
      await ensureQuery(session);
      expect(launches[0]?.options.env?.CLAUDE_CONFIG_DIR).toBe("/custom/relay");
    } finally {
      await session.close();
    }
  });

  test("resumes a seed session with the original session id and data dir", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "paseo-seed-resume-"));
    const bin = writeForkBinary(root, "seed");
    const { queryFactory, launches } = createQueryMock();
    const client = new ClaudeAgentClient({
      logger,
      customProvider: { id: "seed" },
      resolveBinary: async () => bin,
      queryFactory,
    });

    const session = await client.resumeSession({
      provider: "claude",
      sessionId: "seed-session-42",
      metadata: { provider: "claude", cwd: process.cwd() },
    });
    try {
      await ensureQuery(session);
      expect(launches[0]?.options.resume).toBe("seed-session-42");
      expect(launches[0]?.options.env?.CLAUDE_CONFIG_DIR).toBe(
        path.join(fs.realpathSync(root), ".claude-runtime"),
      );
    } finally {
      await session.close();
    }
  });

  test("spawns the resolved fork binary and pins the config dir in the child env", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "paseo-seed-spawn-"));
    const bin = writeForkBinary(root, "seed");
    const { queryFactory, launches } = createQueryMock();
    const spawnSpy = vi.spyOn(spawnUtils, "spawnProcess").mockReturnValue(createChildProcessStub());
    const client = new ClaudeAgentClient({
      logger,
      customProvider: { id: "seed" },
      resolveBinary: async () => bin,
      queryFactory,
    });

    const session = await client.createSession({ provider: "claude", cwd: process.cwd() });
    try {
      await ensureQuery(session);
      const options = launches[0]?.options;
      expect(options).toBeDefined();
      options?.spawnClaudeCodeProcess?.({
        command: bin,
        args: ["--output-format", "stream-json"],
        cwd: process.cwd(),
        env: options.env ?? {},
        signal: new AbortController().signal,
      });

      const spawnCall = spawnSpy.mock.calls.find(([command]) => command === bin);
      expect(spawnCall).toBeDefined();
      const spawnEnv = (spawnCall?.[2] as { baseEnv?: NodeJS.ProcessEnv })?.baseEnv;
      expect(spawnEnv?.CLAUDE_CONFIG_DIR).toBe(path.join(fs.realpathSync(root), ".claude-runtime"));
    } finally {
      await session.close();
    }
  });

  test("spawns the seed binary for real and streams parseable stream-json", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "paseo-seed-real-"));
    const argvFile = path.join(root, "argv.txt");
    const configDirFile = path.join(root, "config-dir.txt");
    const bin = writeForkBinary(root, "seed", { argvFile, configDirFile });
    const { queryFactory, launches } = createQueryMock();
    const client = new ClaudeAgentClient({
      logger,
      customProvider: { id: "seed" },
      resolveBinary: async () => bin,
      queryFactory,
    });

    const session = await client.createSession({ provider: "claude", cwd: process.cwd() });
    try {
      await ensureQuery(session);
      const options = launches[0]?.options;
      expect(options?.pathToClaudeCodeExecutable).toBe(bin);

      // Drive the SDK spawn override without mocking spawnProcess: the fixture
      // binary is launched for real and its stdout is read back by the test.
      const child = options?.spawnClaudeCodeProcess?.({
        command: bin,
        args: ["--output-format", "stream-json", "--verbose", "--input-format", "stream-json"],
        cwd: process.cwd(),
        env: options.env ?? {},
        signal: new AbortController().signal,
      });
      expect(child).toBeDefined();
      const { stdout, exitCode } = await collectChildOutput(child!);
      expect(exitCode).toBe(0);

      // The fixture recorded the argv and env it was actually launched with.
      const argv = fs.readFileSync(argvFile, "utf8").trim().split("\n").filter(Boolean);
      expect(path.basename(bin)).toBe("seed");
      expect(argv).toContain("--output-format");
      expect(argv).toContain("stream-json");
      expect(fs.readFileSync(configDirFile, "utf8")).toBe(
        path.join(fs.realpathSync(root), ".claude-runtime"),
      );

      // The emitted NDJSON is the Claude Code stream-json shape the SDK parses
      // line-by-line; verify one assistant message and the terminal result.
      const events = stdout
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      expect(events.some((event) => event.type === "assistant")).toBe(true);
      expect(events.some((event) => event.type === "result" && event.subtype === "success")).toBe(
        true,
      );
    } finally {
      await session.close();
    }
  });

  test("spawns the relay binary for real with the relay config dir pinned", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "paseo-relay-real-"));
    const argvFile = path.join(root, "argv.txt");
    const configDirFile = path.join(root, "config-dir.txt");
    const bin = writeForkBinary(root, "relay", { argvFile, configDirFile });
    process.env.RELAY_CONFIG_DIR = "/custom/relay";
    const { queryFactory, launches } = createQueryMock();
    const client = new ClaudeAgentClient({
      logger,
      customProvider: { id: "relay" },
      resolveBinary: async () => bin,
      queryFactory,
    });

    const session = await client.createSession({ provider: "claude", cwd: process.cwd() });
    try {
      await ensureQuery(session);
      const options = launches[0]?.options;
      expect(options?.pathToClaudeCodeExecutable).toBe(bin);

      const child = options?.spawnClaudeCodeProcess?.({
        command: bin,
        args: ["--output-format", "stream-json", "--verbose", "--input-format", "stream-json"],
        cwd: process.cwd(),
        env: options.env ?? {},
        signal: new AbortController().signal,
      });
      const { stdout, exitCode } = await collectChildOutput(child!);
      expect(exitCode).toBe(0);

      expect(path.basename(bin)).toBe("relay");
      expect(fs.readFileSync(configDirFile, "utf8")).toBe("/custom/relay");
      const events = stdout
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      expect(events.some((event) => event.type === "result")).toBe(true);
    } finally {
      await session.close();
    }
  });

  test("resumes a seed session and passes --resume through to the spawned binary", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "paseo-seed-resume-real-"));
    const argvFile = path.join(root, "argv.txt");
    const configDirFile = path.join(root, "config-dir.txt");
    const bin = writeForkBinary(root, "seed", { argvFile, configDirFile });
    const { queryFactory, launches } = createQueryMock();
    const client = new ClaudeAgentClient({
      logger,
      customProvider: { id: "seed" },
      resolveBinary: async () => bin,
      queryFactory,
    });

    const session = await client.resumeSession({
      provider: "claude",
      sessionId: "seed-session-42",
      metadata: { provider: "claude", cwd: process.cwd() },
    });
    try {
      await ensureQuery(session);
      const options = launches[0]?.options;
      expect(options?.resume).toBe("seed-session-42");

      const child = options?.spawnClaudeCodeProcess?.({
        command: bin,
        args: [
          "--output-format",
          "stream-json",
          "--verbose",
          "--input-format",
          "stream-json",
          "--resume",
          "seed-session-42",
        ],
        cwd: process.cwd(),
        env: options.env ?? {},
        signal: new AbortController().signal,
      });
      const { exitCode } = await collectChildOutput(child!);
      expect(exitCode).toBe(0);

      const argv = fs.readFileSync(argvFile, "utf8").trim().split("\n").filter(Boolean);
      expect(argv).toContain("--resume");
      expect(argv).toContain("seed-session-42");
      expect(fs.readFileSync(configDirFile, "utf8")).toBe(
        path.join(fs.realpathSync(root), ".claude-runtime"),
      );
    } finally {
      await session.close();
    }
  });

  test("interrupts a streaming fork turn and cancels the stream", async () => {
    const { queryFactory, queryMock, interrupt } = createStreamingQueryMock();
    const client = new ClaudeAgentClient({
      logger,
      customProvider: { id: "seed" },
      resolveBinary: async () => "/fake/seed",
      queryFactory,
    });
    const session = await client.createSession({ provider: "claude", cwd: process.cwd() });
    const events: AgentStreamEvent[] = [];
    const unsubscribe = session.subscribe((event) => events.push(event));
    try {
      await session.startTurn("stream from the seed fork");
      await vi.waitFor(() => expect(queryMock.next).toHaveBeenCalled());
      await session.interrupt();
      await vi.waitFor(() => expect(interrupt).toHaveBeenCalled());
      expect(events.some((event) => event.type === "turn_canceled")).toBe(true);
    } finally {
      unsubscribe();
      await session.close();
    }
  });
});

describe("claude-family-fork registry wiring", () => {
  test("registers seed, relay, and genius as derived claude providers", () => {
    const registry = buildProviderRegistry(logger, {
      providerOverrides: {
        seed: { extends: "claude", label: "Seed" },
        relay: { extends: "claude", label: "Relay" },
        genius: { extends: "claude", label: "Genius" },
      },
    });

    expect(registry.seed).toBeDefined();
    expect(registry.seed.derivedFromProviderId).toBe("claude");
    expect(registry.seed.createClient(logger).provider).toBe("seed");

    expect(registry.relay).toBeDefined();
    expect(registry.relay.derivedFromProviderId).toBe("claude");
    expect(registry.relay.createClient(logger).provider).toBe("relay");

    expect(registry.genius).toBeDefined();
    expect(registry.genius.derivedFromProviderId).toBe("claude");
    expect(registry.genius.createClient(logger).provider).toBe("genius");
  });
});
