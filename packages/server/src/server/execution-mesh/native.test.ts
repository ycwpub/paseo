import { afterEach, expect, it } from "vitest";
import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import {
  readDshHistory,
  readCursorHistory,
  probeAntigravityRemote,
  antigravityRemoteInstance,
  createCursorTerminalAdapter,
} from "./native.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-native-"));
  roots.push(root);
  return root;
}
it("reads DSH native event sequences, not normalized Paseo arrays", async () => {
  const root = await fixture();
  await writeFile(
    path.join(root, "session.json"),
    JSON.stringify({
      header: { id: "session", version: 4, createdAt: 1000, cwd: "/w/app" },
      events: [
        {
          seq: 0,
          type: "user/message",
          time: 1000,
          data: { source: { kind: "user" }, content: [{ type: "text", text: "question" }] },
        },
        {
          seq: 1,
          type: "assistant/message",
          time: 1100,
          data: {
            message: {
              content: [
                { type: "reasoning", text: "thinking" },
                { type: "text", text: "answer" },
              ],
            },
          },
        },
        {
          seq: 2,
          type: "user/message",
          time: 1200,
          data: { source: { kind: "background" }, content: [{ type: "text", text: "not user" }] },
        },
      ],
    }),
  );
  expect(await readDshHistory(root, "session.json", "session")).toEqual([
    { id: "1#0", sessionId: "session", at: 1000, text: "question" },
    { id: "2#0", sessionId: "session", at: 1100, text: "thinking" },
    { id: "2#1", sessionId: "session", at: 1100, text: "answer" },
  ]);
  await expect(readDshHistory(root, "session.json", "other")).rejects.toThrow(/identity/i);
});
it("reads only committed Cursor JSONL with matching native CLI metadata and store", async () => {
  const root = await fixture();
  const uuid = "11111111-2222-3333-4444-555555555555";
  const chat = `chats/workspace/${uuid}`;
  const transcript = `projects/workspace/agent-transcripts/${uuid}.jsonl`;
  await mkdir(path.join(root, chat), { recursive: true });
  await mkdir(path.dirname(path.join(root, transcript)), { recursive: true });
  await writeFile(path.join(root, chat, "store.db"), "native-format-is-owned-by-cursor");
  await writeFile(
    path.join(root, chat, "meta.json"),
    JSON.stringify({ hasConversation: true, cwd: "/w/app", createdAtMs: 1000 }),
  );
  await writeFile(
    path.join(root, transcript),
    JSON.stringify({
      role: "user",
      timestamp: 1000,
      message: { content: [{ type: "text", text: "<user_query>hello</user_query>" }] },
    }) +
      "\nnot-json\n" +
      JSON.stringify({
        role: "assistant",
        timestamp: 2000,
        message: { content: [{ type: "text", text: "answer" }] },
      }) +
      '\n{"role":"assistant"',
  );
  const items = await readCursorHistory(root, chat, transcript, `cursor-cli-${uuid}`);
  expect(items.map((i) => [i.id, i.text, i.at])).toEqual([
    ["1#0", "hello", 1000000],
    ["3#0", "answer", 2000000],
  ]);
  await writeFile(
    path.join(root, chat, "meta.json"),
    JSON.stringify({ hasConversation: false, cwd: "/w/app" }),
  );
  await expect(readCursorHistory(root, chat, transcript, `cursor-cli-${uuid}`)).rejects.toThrow(
    /metadata/i,
  );
  await symlink(path.join(root, transcript), path.join(root, "escape"));
  await expect(readDshHistory(root, "escape", "session")).rejects.toThrow();
});
it("probes real process help flags and keeps Antigravity remote identities isolated", async () => {
  const root = await fixture();
  const script = path.join(root, "help.cjs");
  await writeFile(
    script,
    "process.stdout.write('  --remote-agent enable remote\\n  --project <name> project\\n');",
  );
  expect(await probeAntigravityRemote({ command: process.execPath, args: [script] })).toEqual({
    state: "supported",
    project: true,
  });
  await writeFile(
    script,
    "process.stdout.write('description mentions --remote-agent but not a flag\\n  --help show help\\n');",
  );
  expect((await probeAntigravityRemote({ command: process.execPath, args: [script] })).state).toBe(
    "unsupported",
  );
  expect(antigravityRemoteInstance({ home: root })).toMatchObject({
    runtime: "agy-remote",
    launcher: "agy-remote",
    prefix: "agyr-",
  });
  expect(() => antigravityRemoteInstance({ home: root, prefix: "agy-" })).toThrow(/isolation/i);
  expect(() =>
    antigravityRemoteInstance({
      home: root,
      configDir: path.join(root, ".gemini/antigravity-cli"),
    }),
  ).toThrow(/isolation/i);
});
it("rechecks Cursor foreground/session binding and uses native atomic idle send", async () => {
  const uuid = "11111111-2222-3333-4444-555555555555";
  let pid = 42;
  const calls: string[] = [];
  const adapter = createCursorTerminalAdapter({
    owner: "alice",
    history: async () => [],
    call: async (method, params) => {
      calls.push(method);
      const terminal = {
        address: "t1",
        state: "live",
        created_ms: 1000,
        pid,
        keep: false,
        labels: { "persona.cursor.session": `${uuid}:1000:42` },
        foreground: { pid, name: "cursor-agent" },
        status: { state: "idle", app: "cursor" },
      };
      if (method === "terminal.list") return { terminals: [terminal] };
      if (method === "terminal.get") return terminal;
      if (method === "terminal.send") {
        expect(params).toMatchObject({ terminal: "t1", text: "hello", if: "idle" });
        return { sent: true };
      }
      throw new Error("unknown call");
    },
  });
  const command = {
    id: "prompt",
    principal: "alice",
    adapter: "cursor",
    sessionId: `cursor-cli-${uuid}`,
    expectedRevision: 1000,
    method: "prompt" as const,
    params: { text: "hello" },
  };
  expect(await adapter.mutate(command)).toEqual({ sent: true });
  pid = 43;
  await expect(adapter.mutate({ ...command, id: "again" })).rejects.toThrow(/ownership|binding/i);
  expect(calls.filter((c) => c === "terminal.send")).toHaveLength(1);
});
