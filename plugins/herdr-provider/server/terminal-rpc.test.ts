import type { PluginServerContext } from "@getpaseo/plugin/server";
import { expect, test } from "vitest";
import { registerTerminals } from "../index.server.js";
import { terminal, terminalStream } from "../shared/terminal.js";
import type { HerdrTerminal } from "./provider.js";
import type { TerminalFrame } from "./terminal-bridge.js";

function harness() {
  const handlers = new Map<string, unknown>();
  const writes: string[] = [];
  const sizes: number[][] = [];
  let closed = 0;
  let send!: (frame: TerminalFrame) => void;
  const endpoint: HerdrTerminal = async () => ({ text: "owned-screen" });
  endpoint.attach = (_mode, onFrame) => {
    send = onFrame;
    return {
      async write(data) {
        writes.push(data);
      },
      async resize(cols, rows) {
        sizes.push([cols, rows]);
      },
      close() {
        closed++;
      },
    };
  };
  const terminals = new Map([
    ["owned", endpoint],
    ["other", endpoint],
  ]);
  const server = {
    handle(contract, handler) {
      handlers.set(contract.name, handler);
    },
  } satisfies Pick<PluginServerContext, "handle">;
  const cleanup = registerTerminals(server, terminals);
  function invoke(name: string, input: unknown, context: unknown = {}) {
    const handler = handlers.get(name);
    if (typeof handler !== "function") throw new Error("Missing handler");
    const parsed =
      name === terminal.name ? terminal.input.parse(input) : terminalStream.input.parse(input);
    return Reflect.apply(handler, undefined, [parsed, context]);
  }
  const controller = new AbortController();
  const frames: TerminalFrame[] = [];
  const context = {
    signal: controller.signal,
    async push(frame: TerminalFrame) {
      frames.push(terminalStream.event.parse(frame));
    },
  };
  const input = { sessionId: "owned", attachmentId: "attachment", mode: "control" };
  return {
    invoke,
    controller,
    context,
    input,
    frames,
    writes,
    sizes,
    cleanup,
    send: (frame: TerminalFrame) => send(frame),
    closed: () => closed,
  };
}

test("typed subscription preserves order, restricts ownership and detaches exactly once", async () => {
  const h = harness();
  const lifetime = h.invoke("terminal.stream", h.input, h.context);
  try {
    h.send({ type: "ready", transport: "herdr-cli-stream" });
    h.send({ type: "output", data: "first" });
    h.send({ type: "output", data: "second" });
    await expect.poll(() => h.frames.length).toBe(3);
    expect(h.frames.map((f) => f.type)).toEqual(["ready", "output", "output"]);
    await expect(h.invoke("terminal.stream", h.input, h.context)).rejects.toThrow("already exists");
    await expect(
      h.invoke("terminal", { ...h.input, sessionId: "other", operation: "input", data: "bad" }),
    ).rejects.toThrow("owned");
    await h.invoke("terminal", { ...h.input, operation: "input", data: "hello" });
    await h.invoke("terminal", { ...h.input, operation: "resize", cols: 101, rows: 37 });
    expect(h.writes).toEqual(["hello"]);
    expect(h.sizes).toEqual([[101, 37]]);
    await h.invoke("terminal", { ...h.input, operation: "detach" });
    await lifetime;
    expect(h.closed()).toBe(1);
    await expect(
      h.invoke("terminal", { ...h.input, operation: "input", data: "late" }),
    ).rejects.toThrow("owned");
  } finally {
    h.cleanup();
  }
});

test("abort drops queued output and releases attachment without waiting for a stalled push", async () => {
  const h = harness();
  let release!: () => void;
  const stall = new Promise<void>((resolve) => {
    release = resolve;
  });
  const frames: TerminalFrame[] = [];
  const lifetime = h.invoke("terminal.stream", h.input, {
    signal: h.controller.signal,
    async push(frame: TerminalFrame) {
      frames.push(frame);
      await stall;
    },
  });
  try {
    h.send({ type: "output", data: "first" });
    h.send({ type: "output", data: "queued" });
    await expect.poll(() => frames.length).toBe(1);
    h.controller.abort();
    await lifetime;
    expect(h.closed()).toBe(1);
    release();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(frames).toEqual([{ type: "output", data: "first" }]);
  } finally {
    release();
    h.cleanup();
  }
});

test("slow subscribers fail closed at the bounded queue limit", async () => {
  const h = harness();
  const lifetime = h.invoke("terminal.stream", h.input, h.context);
  const rejected = expect(lifetime).rejects.toThrow("cannot keep up");
  for (let i = 0; i < 3; i++) h.send({ type: "output", data: "x".repeat(1024 * 1024) });
  await rejected;
  expect(h.closed()).toBe(1);
  expect(h.frames).toEqual([]);
  h.cleanup();
});

test("exit and host cleanup end subscriptions; already aborted subscriptions never attach", async () => {
  const h = harness();
  const lifetime = h.invoke("terminal.stream", h.input, h.context);
  h.send({ type: "exit", exitCode: 7 });
  await lifetime;
  expect(h.frames).toEqual([{ type: "exit", exitCode: 7 }]);
  expect(h.closed()).toBe(1);
  const second = h.invoke("terminal.stream", { ...h.input, attachmentId: "second" }, h.context);
  h.cleanup();
  await second;
  expect(h.closed()).toBe(2);
  h.controller.abort();
  await h.invoke("terminal.stream", h.input, h.context);
  expect(h.closed()).toBe(2);
});
