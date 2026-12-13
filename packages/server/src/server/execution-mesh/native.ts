import { spawn } from "node:child_process";
import path from "node:path";
import { z } from "zod";
import {
  MeshHistoryItemSchema,
  MeshIdSchema,
  type MeshHistoryItem,
} from "../../../../protocol/src/execution-mesh.js";
import { assertBoundedJson } from "../../../../protocol/src/extension-compatibility.js";
import { openBoundFile } from "../extension-compatibility/authority.js";
import { RuntimeRejected, type RuntimeAdapter } from "./runtime.js";
import { deadline } from "./service.js";

async function snapshot(root: string, file: string, maxBytes: number) {
  const handle = await openBoundFile(root, file, false, maxBytes);
  try {
    const before = await handle.stat();
    const bytes = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const after = await handle.stat();
    if (
      before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs ||
      before.ctimeMs !== after.ctimeMs
    )
      throw new Error("Native file changed during snapshot");
    return { text: bytes.subarray(0, offset).toString("utf8"), at: Math.floor(before.mtimeMs) };
  } finally {
    await handle.close();
  }
}
const block = z.object({ type: z.string(), text: z.string().max(64000).optional() }).passthrough();
const dshEvent = z
  .object({
    seq: z
      .number()
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER - 1),
    type: z.string(),
    time: z.number().int().nonnegative(),
    surfaceOp: z.string().optional(),
    data: z
      .object({
        source: z.object({ kind: z.string() }).passthrough().optional(),
        content: z.array(block).max(128).optional(),
        message: z
          .object({ content: z.array(block).max(128).optional() })
          .passthrough()
          .optional(),
      })
      .passthrough(),
  })
  .passthrough();

/** DSH persistence.read() returns {header,events}; no recent-session filter or writes to its store. */
export function projectDshHistory(input: unknown, sessionId: string): MeshHistoryItem[] {
  MeshIdSchema.parse(sessionId);
  assertBoundedJson(input, 16 * 1024 * 1024);
  const data = z
    .object({
      header: z
        .object({
          id: z.string(),
          origin: z.string().optional(),
          parentSession: z.string().optional(),
        })
        .passthrough(),
      events: z.array(dshEvent).max(5000),
    })
    .passthrough()
    .parse(input);
  if (data.header.id !== sessionId) throw new Error("DSH snapshot identity mismatch");
  const items: MeshHistoryItem[] = [];
  for (const event of data.events) {
    if (event.type === "user/message" && event.data.source?.kind !== "user") continue;
    if (!["user/message", "assistant/message", "tool/result"].includes(event.type)) continue;
    if (
      event.type === "tool/result" &&
      event.surfaceOp !== undefined &&
      event.surfaceOp !== "append"
    )
      continue;
    const content =
      event.type === "user/message" ? event.data.content : event.data.message?.content;
    for (const [index, part] of (content ?? []).entries()) {
      if (!["text", "reasoning"].includes(part.type) || !part.text) continue;
      items.push(
        MeshHistoryItemSchema.parse({
          id: `${event.seq + 1}#${index}`,
          sessionId,
          at: event.time,
          text: part.text,
          ...(data.header.parentSession ? { parentId: data.header.parentSession } : {}),
        }),
      );
    }
  }
  if (items.length > 5000 || new Set(items.map((i) => i.id)).size !== items.length)
    throw new Error("DSH history bounds/duplicate identity");
  return items;
}
/** For exported persistence snapshots. Live DSH callers use projectDshHistory with persistence.read(). */
export async function readDshHistory(root: string, file: string, sessionId: string) {
  return projectDshHistory(
    JSON.parse((await snapshot(root, file, 16 * 1024 * 1024)).text),
    sessionId,
  );
}
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
function cursorNativeId(sessionId: string): string {
  const native = sessionId.startsWith("cursor-cli-") ? sessionId.slice(11) : "";
  if (!uuid.test(native)) throw new RuntimeRejected("Cursor session identity denied");
  return native;
}
function persistedTime(value: unknown): number | undefined {
  let time = NaN;
  if (typeof value === "string") time = Date.parse(value);
  else if (typeof value === "number") time = value < 1e11 ? value * 1000 : value;
  return Number.isSafeInteger(time) && time > 0 ? time : undefined;
}
export async function readCursorHistory(
  root: string,
  chat: string,
  transcript: string,
  sessionId: string,
): Promise<MeshHistoryItem[]> {
  const native = cursorNativeId(sessionId);
  if (
    !/^chats\/[^/]+\/[^/]+$/.test(chat) ||
    chat.split("/").at(-1) !== native ||
    !new RegExp(`^projects/[^/]+/agent-transcripts/(?:${native}/)?${native}\\.jsonl$`).test(
      transcript,
    )
  )
    throw new Error("Cursor native path identity denied");
  const meta = z
    .object({ hasConversation: z.boolean(), cwd: z.string().max(4096) })
    .passthrough()
    .parse(JSON.parse((await snapshot(root, `${chat}/meta.json`, 8192)).text));
  if (!meta.hasConversation || !path.isAbsolute(meta.cwd))
    throw new Error("Cursor CLI metadata required");
  const store = await openBoundFile(root, `${chat}/store.db`, false, 16 * 1024 * 1024);
  await store.close();
  const { text, at } = await snapshot(root, transcript, 16 * 1024 * 1024);
  const lines = text.slice(0, text.lastIndexOf("\n") + 1).split("\n");
  lines.pop();
  if (lines.length > 5000) throw new Error("Cursor history record limit");
  const items: MeshHistoryItem[] = [];
  for (const [index, line] of lines.entries()) {
    let record;
    try {
      record = z
        .object({
          role: z.enum(["user", "assistant"]),
          message: z.object({ content: z.array(block).max(128) }).passthrough(),
          timestamp: z.unknown().optional(),
          ts: z.unknown().optional(),
          created_at: z.unknown().optional(),
          createdAt: z.unknown().optional(),
          createdAtMs: z.unknown().optional(),
        })
        .passthrough()
        .parse(JSON.parse(line));
    } catch {
      continue;
    }
    let partIndex = 0;
    for (const part of record.message.content) {
      if (part.type !== "text" || !part.text?.trim()) continue;
      const wrapped =
        record.role === "user"
          ? /^(?:<timestamp>([^<\r\n]+)<\/timestamp>\s*)?<user_query>(?:\r?\n)?([\s\S]*?)(?:\r?\n)?<\/user_query>\s*$/.exec(
              part.text,
            )
          : null;
      const time =
        [
          record.timestamp,
          record.ts,
          wrapped?.[1],
          record.created_at,
          record.createdAt,
          record.createdAtMs,
        ]
          .map(persistedTime)
          .find((v) => v !== undefined) ?? at;
      items.push(
        MeshHistoryItemSchema.parse({
          id: `${index + 1}#${partIndex++}`,
          sessionId,
          at: time,
          text: wrapped?.[2] ?? part.text,
        }),
      );
      if (items.length > 5000) throw new Error("Cursor history item limit");
    }
  }
  return items;
}
export async function probeAntigravityRemote(options: {
  command: string;
  args?: string[];
  timeoutMs?: number;
}): Promise<{ state: "supported" | "unsupported" | "unverified"; project: boolean }> {
  const timeout = options.timeoutMs ?? 10000;
  if (!path.isAbsolute(options.command) || timeout < 1 || timeout > 10000)
    throw new Error("Remote probe command/deadline denied");
  return new Promise((resolve) => {
    const child = spawn(options.command, [...(options.args ?? []), "acp", "--help"], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let output = "";
    let failed = false;
    const timer = setTimeout(() => {
      failed = true;
      child.kill("SIGKILL");
    }, timeout);
    const take = (bytes: Buffer) => {
      if (Buffer.byteLength(output) + bytes.length > 256 * 1024) {
        failed = true;
        child.kill("SIGKILL");
      } else output += bytes.toString("utf8");
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.on("error", () => {
      failed = true;
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const flags = new Set(
        output.split(/\r?\n/).flatMap((line) => {
          const match = /^\s*(?:-[A-Za-z],\s*)?(--[A-Za-z0-9][A-Za-z0-9_-]*)(?:[\s=]|$)/.exec(line);
          return match ? [match[1]] : [];
        }),
      );
      if (failed || code !== 0 || !flags.size)
        return resolve({ state: "unverified", project: false });
      return resolve({
        state: flags.has("--remote-agent") ? "supported" : "unsupported",
        project: flags.has("--remote-agent") && flags.has("--project"),
      });
    });
  });
}
export function antigravityRemoteInstance(input: {
  home: string;
  runtime?: string;
  launcher?: string;
  prefix?: string;
  configDir?: string;
  localConfigDir?: string;
}) {
  const runtime = input.runtime ?? "agy-remote",
    launcher = input.launcher ?? "agy-remote",
    prefix = input.prefix ?? "agyr-";
  const configDir = path.resolve(
    input.configDir ?? path.join(input.home, ".gemini/antigravity-cli-remote"),
  );
  const local = [path.join(input.home, ".gemini/antigravity-cli"), input.localConfigDir]
    .filter((v): v is string => !!v)
    .map((v) => path.resolve(v));
  if (
    runtime === "agy" ||
    launcher === "agy" ||
    prefix.startsWith("agy-") ||
    "agy-".startsWith(prefix) ||
    !/^[a-z][a-z0-9-]{1,31}$/.test(prefix) ||
    local.some(
      (dir) =>
        configDir === dir ||
        configDir.startsWith(dir + path.sep) ||
        dir.startsWith(configDir + path.sep),
    )
  )
    throw new Error("Antigravity remote isolation denied");
  MeshIdSchema.parse(runtime);
  MeshIdSchema.parse(launcher);
  return { runtime, launcher, prefix, configDir };
}
const terminalSchema = z
  .object({
    address: z.string().regex(/^t[0-9a-z]+$/),
    state: z.literal("live"),
    created_ms: z.number().int().positive(),
    pid: z.number().int().positive(),
    keep: z.literal(false),
    labels: z.record(z.string(), z.string()),
    foreground: z.object({ pid: z.number().int().positive(), name: z.string() }).passthrough(),
    status: z
      .object({ state: z.literal("idle"), app: z.enum(["cursor", "cursor-agent"]) })
      .passthrough(),
  })
  .passthrough();
export function createCursorTerminalAdapter(input: {
  owner: string;
  history: RuntimeAdapter["history"];
  call: (method: string, params: Record<string, unknown>) => Promise<unknown>;
}): RuntimeAdapter {
  MeshIdSchema.parse(input.owner);
  async function inspect(sessionId: string) {
    const native = cursorNativeId(sessionId);
    const listed = z
      .object({ terminals: z.array(z.unknown()).max(128) })
      .parse(await deadline(input.call("terminal.list", {}), 2000));
    const matches = listed.terminals.filter((value) => {
      const t = z
        .object({ labels: z.record(z.string(), z.string()) })
        .passthrough()
        .safeParse(value);
      return t.success && t.data.labels["persona.cursor.session"]?.startsWith(native + ":");
    });
    if (matches.length !== 1)
      throw new RuntimeRejected("Cursor terminal ownership ambiguous or unavailable");
    const listedTarget = terminalSchema.safeParse(matches[0]);
    if (!listedTarget.success)
      throw new RuntimeRejected("Cursor native idle ownership unavailable");
    const observed = terminalSchema.safeParse(
      await deadline(input.call("terminal.get", { terminal: listedTarget.data.address }), 2000),
    );
    if (!observed.success) throw new RuntimeRejected("Cursor terminal ownership changed");
    const t = observed.data;
    if (
      t.address !== listedTarget.data.address ||
      t.created_ms !== listedTarget.data.created_ms ||
      t.foreground.pid !== t.pid ||
      !["agent", "cursor-agent", "cursor-agent-normal", "cursor-agent-sea"].includes(
        path.basename(t.foreground.name),
      ) ||
      t.labels["persona.cursor.session"] !== `${native}:${t.created_ms}:${t.pid}`
    )
      throw new RuntimeRejected("Cursor terminal binding ownership changed");
    return t;
  }
  return {
    capabilities: ["prompt"],
    history: input.history,
    inspect: async (id) => {
      const t = await inspect(id);
      return { revision: t.created_ms, owner: input.owner, takeover: false };
    },
    async mutate(command) {
      if (command.principal !== input.owner || command.method !== "prompt")
        throw new RuntimeRejected("Cursor capability/owner denied");
      const text = z
        .object({ text: z.string().min(1).max(64000) })
        .strict()
        .parse(command.params).text;
      if (/^\s*[!/&]/u.test(text) || /[\p{Cc}]/u.test(text.replace(/[\r\n\t]/g, "")))
        throw new RuntimeRejected("Cursor terminal accepts chat text only");
      const t = await inspect(command.sessionId);
      if (t.created_ms !== command.expectedRevision)
        throw new RuntimeRejected("Cursor revision mismatch");
      return input.call("terminal.send", { terminal: t.address, text, if: "idle" });
    },
  };
}
