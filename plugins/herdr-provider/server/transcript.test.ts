import { appendFile, mkdtemp, mkdir, rm, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { HerdrSidecar } from "./sidecar.js";
import type { ProviderEvent } from "@getpaseo/plugin/server/provider";
import {
  defaultTranscriptReaderRegistry,
  claudeCodeTranscriptAdapter,
  TranscriptFileTailer,
} from "./transcript-sidecar.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

test("preserves UTF-8 split across polls and resets parsers on same-size file replacement", async () => {
  const root = await mkdtemp("/private/tmp/herdr-utf8-");
  roots.push(root);
  const path = join(root, "session.jsonl");
  const row = Buffer.from(
    JSON.stringify({
      type: "assistant",
      message: {
        id: "r1",
        content: [{ type: "text", text: "你好" }],
        usage: { input_tokens: 2, output_tokens: 1 },
      },
    }) + "\n",
  );
  const cut = row.indexOf(Buffer.from("你")) + 1;
  await writeFile(path, row.subarray(0, cut));
  const tailer = new TranscriptFileTailer(path, claudeCodeTranscriptAdapter);
  expect(await tailer.poll()).toEqual([]);
  await appendFile(path, row.subarray(cut));
  expect(await tailer.poll()).toContainEqual(
    expect.objectContaining({ type: "text", data: { text: "你好" } }),
  );
  await rename(path, join(root, "old.jsonl"));
  await writeFile(path, row);
  expect((await tailer.poll()).some((e) => e.type === "turn_usage")).toBe(true);
});

test("bounds reads and skips oversized incomplete rows without corrupting subsequent JSON", async () => {
  const root = await mkdtemp("/private/tmp/herdr-bounded-");
  roots.push(root);
  const path = join(root, "session.jsonl");
  await writeFile(
    path,
    "x".repeat(3 * 1024 * 1024) +
      "\n" +
      JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "text", text: "after-limit" }] },
      }) +
      "\n",
  );
  const tailer = new TranscriptFileTailer(path, claudeCodeTranscriptAdapter);
  const events = [];
  for (let i = 0; i < 6; i++) events.push(...(await tailer.poll()));
  expect(events).toContainEqual(
    expect.objectContaining({ type: "text", data: { text: "after-limit" } }),
  );
});

test("retains all 15 upstream transcript adapters rather than only Codex and Claude", () => {
  expect(defaultTranscriptReaderRegistry.listAdapters()).toHaveLength(15);
  for (const kind of [
    "claude",
    "codex",
    "agy",
    "cursor",
    "traecli",
    "omp",
    "pi",
    "grok",
    "kimi",
    "qwen",
    "copilot",
    "droid",
    "qodercli",
    "gemini",
    "opencode",
  ])
    expect(defaultTranscriptReaderRegistry.getForAgent(kind)).toBeDefined();
  expect(defaultTranscriptReaderRegistry.getForAgent("muse")).toBeUndefined();
});

test("discovers transcripts in session custom directories even with an explicit home", async () => {
  const root = await mkdtemp("/private/tmp/herdr-custom-dir-");
  roots.push(root);
  const custom = join(root, "custom-codex");
  await mkdir(join(custom, "sessions"), { recursive: true });
  const path = join(custom, "sessions", "native.jsonl");
  await writeFile(
    path,
    JSON.stringify({ type: "session_meta", payload: { id: "native", cwd: root } }) + "\n",
  );
  const context = {
    agentId: "owned",
    agentKind: "codex",
    cwd: root,
    homeDir: join(root, "empty-home"),
    env: { CODEX_HOME: custom },
    nativeSessionId: "native",
    startedAtMs: Date.now(),
  };
  const adapter = defaultTranscriptReaderRegistry.getForAgent("codex")!;
  expect(await adapter.discoverFile(context)).toBe(path);
  expect(await adapter.snapshotExistingFiles?.(context)).toContain(path);
});

test("silent restore skips history when a transcript appears late, then emits only new output", async () => {
  const root = await mkdtemp("/private/tmp/herdr-late-sidecar-");
  roots.push(root);
  const path = join(root, "late.jsonl");
  const events: ProviderEvent[] = [];
  const sidecar = await HerdrSidecar.create(
    {
      agentId: "owned",
      agentKind: "claude",
      cwd: root,
      homeDir: root,
      transcriptPath: path,
      startedAtMs: Date.now(),
    },
    false,
    (event) => events.push(event),
  );
  await sidecar!.initialize("native", false);
  await writeFile(
    path,
    JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "old" }] } }) +
      "\n",
  );
  await sidecar!.poll("native");
  expect(events).toEqual([]);
  await appendFile(
    path,
    JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "new" }] } }) +
      "\n",
  );
  await sidecar!.poll("native");
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "timeline.item",
      item: expect.objectContaining({ text: "new" }),
    }),
  );
});

test("tails structured thinking, paired tools and deduplicated usage through partial lines", async () => {
  const root = await mkdtemp("/private/tmp/herdr-sidecar-");
  roots.push(root);
  const path = join(root, "session.jsonl");
  await writeFile(path, "{bad}\n");
  const tailer = new TranscriptFileTailer(path, claudeCodeTranscriptAdapter);
  const row = JSON.stringify({
    type: "assistant",
    message: {
      id: "request-1",
      content: [
        { type: "thinking", thinking: "Reasoning" },
        { type: "tool_use", id: "call-1", name: "Read", input: { path: "file.ts" } },
        { type: "text", text: "Structured answer" },
      ],
      usage: { input_tokens: 12, output_tokens: 3 },
    },
  });
  await appendFile(path, row.slice(0, 30));
  expect(await tailer.poll()).toEqual([]);
  await appendFile(
    path,
    row.slice(30) +
      "\n" +
      JSON.stringify({
        type: "user",
        message: {
          content: [{ type: "tool_result", tool_use_id: "call-1", content: "File contents" }],
        },
      }) +
      "\n",
  );
  const events = await tailer.poll();
  expect(events.map((event) => event.type)).toEqual([
    "thinking",
    "tool_call",
    "text",
    "turn_usage",
    "tool_result",
  ]);
  expect(events.at(-1)?.data).toMatchObject({ id: "call-1", name: "Read", status: "completed" });
  await appendFile(path, row + "\n");
  expect((await tailer.poll()).filter((event) => event.type === "turn_usage")).toEqual([]);
});
