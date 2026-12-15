import { promises as fs } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  ProcessConfigSchema,
  ProcessIdSchema,
  type ProcessConfig,
  type ProcessEvent,
} from "@getpaseo/protocol/process-management";
import { writeJsonFileAtomic } from "../atomic-file.js";

export const IdentitySchema = z.object({
  pid: z.number().int().positive(),
  startedAt: z.string(),
  commandLine: z.string(),
});
export type Identity = z.infer<typeof IdentitySchema>;
export const RuntimeSchema = z.object({
  identity: IdentitySchema.nullable(),
  worker: IdentitySchema.nullable(),
  status: z.enum([
    "stopped",
    "starting",
    "running",
    "stopping",
    "failed",
    "restarting",
    "paused",
    "external",
    "unknown",
  ]),
  restartTimes: z.array(z.number()),
  restartCount: z.number(),
  nextRestartAt: z.number(),
  healthFailures: z.number(),
  error: z.string().nullable(),
  appliedRevision: z.string(),
  ownedGroup: z.boolean(),
  externalFerry: z.boolean().optional(),
});
export type Runtime = z.infer<typeof RuntimeSchema>;
export const initialRuntime = (): Runtime => ({
  identity: null,
  worker: null,
  status: "stopped",
  restartTimes: [],
  restartCount: 0,
  nextRestartAt: 0,
  healthFailures: 0,
  error: null,
  appliedRevision: "initial",
  ownedGroup: false,
});
export const ControlSchema = z.object({
  desired: z.enum(["running", "stopped"]),
  revision: z.string(),
  resetBudget: z.boolean(),
});
export type Control = z.infer<typeof ControlSchema>;
function redactValue(_match: string, prefix: string, value: string): string {
  const quote = value[0] === '"' || value[0] === "'" ? value[0] : "";
  return `${prefix}${quote}[REDACTED]${quote}`;
}
export const redact = (text: string, secrets: readonly string[] = []): string => {
  for (const secret of [...new Set(secrets)].filter(Boolean).sort((a, b) => b.length - a.length))
    text = text.split(secret).join("[REDACTED]");
  return text
    .replace(
      /((?:--?[\w-]*(?:token|password|secret|api[_-]?key|authorization)[\w-]*)\s+)("[^"]*"|'[^']*'|[^\s]+)/gi,
      redactValue,
    )
    .replace(/(Bearer\s+)[^\s"']+/gi, "$1[REDACTED]")
    .replace(
      /(\b(?:[\w-]*(?:token|password|secret|api[_-]?key|authorization)[\w-]*)["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s"',;]+)/gi,
      redactValue,
    )
    .replace(/\b(?:sk-[\w-]{8,}|gh[pousr]_[\w]{10,})\b/g, "[REDACTED]")
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, "$1[REDACTED]@");
};

const LOG_BYTES = 10 * 1024 * 1024;
const EVENT_BYTES = 1024 * 1024;
const EventRecordSchema = z.object({
  at: z.string(),
  type: z.string(),
  message: z.string(),
  sequence: z.number().int().nonnegative().optional(),
});
type EventRecord = z.infer<typeof EventRecordSchema> & { sequence: number };
export interface EventPageOptions {
  cursor?: string;
  limit?: number;
  since?: string;
  type?: string;
}
type LogStream = "all" | "stdout" | "stderr";
const CursorSchema = z.object({
  kind: z.enum(["logs", "events"]),
  id: z.string(),
  stream: z.string(),
  since: z.string(),
  position: z.number().int().nonnegative(),
  inode: z.number().int().nonnegative(),
});
type Cursor = z.infer<typeof CursorSchema>;
const encodeCursor = (value: Cursor) =>
  `v1.${Buffer.from(JSON.stringify(value)).toString("base64url")}`;
function decodeCursor(
  value: string,
  expected: Pick<Cursor, "kind" | "id" | "stream" | "since">,
): Cursor {
  try {
    if (!value.startsWith("v1.") || value.length > 4096) throw new Error();
    const cursor = CursorSchema.parse(
      JSON.parse(Buffer.from(value.slice(3), "base64url").toString("utf8")),
    );
    if (
      !Number.isSafeInteger(cursor.position) ||
      !Number.isSafeInteger(cursor.inode) ||
      Object.entries(expected).some(([key, item]) => cursor[key as keyof Cursor] !== item)
    )
      throw new Error();
    return cursor;
  } catch {
    throw new Error("Invalid cursor or changed filters");
  }
}
function pageLimit(limit: number) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error("Invalid page limit");
  return limit;
}
function sinceTime(since?: string) {
  if (since && !Number.isFinite(Date.parse(since))) throw new Error("Invalid since timestamp");
  return since ? Date.parse(since) : -Infinity;
}
function boundedText(text: string, bytes: number) {
  const buffer = Buffer.from(text);
  let start = Math.max(0, buffer.length - bytes);
  while (start < buffer.length && (buffer[start]! & 0xc0) === 0x80) start++;
  return buffer.subarray(start);
}

interface LogFile {
  inode: number;
  data: Buffer;
}
async function readLogFiles(base: string): Promise<LogFile[]> {
  const files: LogFile[] = [];
  // Open oldest first: an inode follows its content when renamed by rotation.
  for (let index = 4; index >= 0; index--) {
    let handle;
    try {
      handle = await fs.open(index ? `${base}.${index}` : base, "r");
      const stat = await handle.stat();
      files.push({ inode: stat.ino, data: await handle.readFile() });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    } finally {
      await handle?.close();
    }
  }
  return files;
}
function logStart(files: LogFile[], point: Cursor | undefined, tail: boolean, limit: number) {
  let fileIndex = point?.inode ? files.findIndex((file) => file.inode === point.inode) : 0;
  if (fileIndex < 0) throw new Error("Log cursor expired; retained history no longer contains it");
  let offset = point?.position ?? 0;
  if (offset > files[fileIndex]!.data.length) throw new Error("Invalid log cursor offset");
  if (tail) {
    let remaining = limit;
    for (let index = files.length - 1; index >= 0; index--) {
      const data = files[index]!.data;
      let end = data.length;
      while (end > 0 && remaining > 0) {
        end = data.lastIndexOf(10, end - 2) + 1;
        remaining--;
      }
      fileIndex = index;
      offset = end;
      if (!remaining) break;
    }
  }
  return { fileIndex, offset };
}
function readLogPage(
  files: LogFile[],
  start: { fileIndex: number; offset: number },
  limit: number,
  time: number,
) {
  const lines: string[] = [];
  let bytes = 0;
  let { fileIndex, offset } = start;
  for (; fileIndex < files.length; fileIndex++) {
    const file = files[fileIndex]!;
    while (offset < file.data.length) {
      const newline = file.data.indexOf(10, offset);
      const end = newline < 0 ? file.data.length : newline + 1;
      const line = file.data.subarray(offset, end).toString("utf8");
      const matches = time === -Infinity || Date.parse(line.slice(1, line.indexOf("]"))) >= time;
      if (matches && lines.length && bytes + end - offset > EVENT_BYTES)
        return { text: lines.join(""), inode: file.inode, position: offset };
      offset = end;
      if (matches) {
        lines.push(line);
        bytes += Buffer.byteLength(line);
      }
      if (lines.length >= limit)
        return { text: lines.join(""), inode: file.inode, position: offset };
    }
    if (fileIndex < files.length - 1) offset = 0;
  }
  return { text: lines.join(""), inode: files.at(-1)!.inode, position: offset };
}

async function optionalJson(file: string): Promise<unknown | undefined> {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export class ServiceStore {
  readonly root: string;
  private readonly writes = new Map<string, Promise<void>>();
  constructor(home: string) {
    this.root = join(home, "services");
  }
  directory(id: string) {
    return join(this.root, ProcessIdSchema.parse(id));
  }
  async initialize(id: string) {
    await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
    await fs.chmod(this.root, 0o700);
    for (const directory of [this.directory(id), join(this.directory(id), "raw")]) {
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      await fs.chmod(directory, 0o700);
      for (const name of ["output.log", "stdout.log", "stderr.log"]) {
        const file = join(directory, name);
        await fs.appendFile(file, "", { mode: 0o600 });
        await fs.chmod(file, 0o600);
      }
    }
  }
  async listIds() {
    try {
      return (await fs.readdir(this.root, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory() && ProcessIdSchema.safeParse(entry.name).success)
        .map((entry) => entry.name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }
  async config(id: string): Promise<ProcessConfig & { id: string }> {
    return ProcessConfigSchema.extend({ id: ProcessIdSchema }).parse(
      await optionalJson(join(this.directory(id), "config.json")),
    );
  }
  private async secrets(id: string): Promise<string[]> {
    const config = await optionalJson(join(this.directory(id), "config.json"));
    if (config === undefined) return [];
    return Object.values(ProcessConfigSchema.parse(config).env ?? {})
      .map((reference) => process.env[reference])
      .filter((value): value is string => Boolean(value));
  }
  async redactForService(id: string, text: string): Promise<string> {
    return redact(text, await this.secrets(id));
  }
  async publicConfig(id: string): Promise<ProcessConfig & { id: string }> {
    const config = await this.config(id);
    const secrets = await this.secrets(id);
    const safe = (text: string) => redact(text, secrets);
    let secretArgument = false;
    const args = config.args?.map((argument) => {
      const hide = secretArgument;
      secretArgument = /^--?[\w-]*(?:token|password|secret|api[_-]?key|authorization)[\w-]*$/i.test(
        argument,
      );
      return hide ? "[REDACTED]" : safe(argument);
    });
    return {
      ...config,
      name: safe(config.name),
      command: safe(config.command),
      executable: config.executable === undefined ? undefined : safe(config.executable),
      args,
      cwd: safe(config.cwd),
      healthUrl: config.healthUrl === undefined ? undefined : safe(config.healthUrl),
      stopCommand: config.stopCommand === undefined ? undefined : safe(config.stopCommand),
      statusCommand: config.statusCommand === undefined ? undefined : safe(config.statusCommand),
    };
  }
  async saveConfig(config: ProcessConfig & { id: string }) {
    await this.initialize(config.id);
    await writeJsonFileAtomic(
      join(this.directory(config.id), "config.json"),
      config,
      undefined,
      0o600,
    );
  }
  async runtime(id: string): Promise<Runtime> {
    const data = await optionalJson(join(this.directory(id), "runtime.json"));
    return data === undefined ? initialRuntime() : RuntimeSchema.parse(data);
  }
  async saveRuntime(id: string, runtime: Runtime) {
    await writeJsonFileAtomic(join(this.directory(id), "runtime.json"), runtime, undefined, 0o600);
  }
  async control(id: string): Promise<Control> {
    const data = await optionalJson(join(this.directory(id), "control.json"));
    return data === undefined
      ? { desired: "stopped", revision: "initial", resetBudget: false }
      : ControlSchema.parse(data);
  }
  async saveControl(id: string, control: Control) {
    await writeJsonFileAtomic(join(this.directory(id), "control.json"), control, undefined, 0o600);
  }
  private async serialize(id: string, write: () => Promise<void>) {
    const previous = this.writes.get(id) ?? Promise.resolve();
    const pending = previous.catch(() => {}).then(write);
    this.writes.set(id, pending);
    try {
      await pending;
    } finally {
      if (this.writes.get(id) === pending) this.writes.delete(id);
    }
  }
  async appendLog(id: string, stream: "stdout" | "stderr", data: string) {
    await this.serialize(id, async () => {
      await this.initialize(id);
      const at = new Date().toISOString();
      const format = (text: string) =>
        text
          .replace(/\n$/, "")
          .split("\n")
          .map((line) => `[${at}] [${stream}] ${line}\n`)
          .join("");
      const raw = format(data);
      const safe = format(await this.redactForService(id, data));
      for (const name of [`${stream}.log`, "output.log"]) {
        await this.appendBounded(id, join("raw", name), raw);
        await this.appendBounded(id, name, safe);
      }
    });
  }
  private async appendBounded(id: string, name: string, text: string) {
    const file = join(this.directory(id), name);
    const size = await fs.stat(file).then(
      (stat) => stat.size,
      (error) => {
        if (error.code === "ENOENT") return 0;
        throw error;
      },
    );
    const bytes = boundedText(text, LOG_BYTES);
    if (size + bytes.length > LOG_BYTES) {
      await fs.rm(`${file}.4`, { force: true });
      for (let index = 3; index >= 0; index--)
        await fs
          .rename(index === 0 ? file : `${file}.${index}`, `${file}.${index + 1}`)
          .catch((error) => {
            if (error.code !== "ENOENT") throw error;
          });
    }
    await fs.appendFile(file, bytes, { mode: 0o600 });
    await fs.chmod(file, 0o600);
  }
  async event(id: string, type: string, message: string) {
    await this.serialize(id, async () => {
      await this.initialize(id);
      const events = await this.eventRecords(id);
      const counterFile = join(this.directory(id), "event-sequence.json");
      const previous = z
        .number()
        .int()
        .nonnegative()
        .parse((await optionalJson(counterFile)) ?? 0);
      const sequence = Math.max(previous, events.at(-1)?.sequence ?? 0) + 1;
      await writeJsonFileAtomic(counterFile, sequence, undefined, 0o600);
      const at = new Date().toISOString();
      const secrets = await this.secrets(id);
      for (const raw of [false, true]) {
        const records = raw ? await this.eventRecords(id, true) : events;
        records.push({
          at,
          sequence,
          type: raw ? type : redact(type, secrets),
          message: raw ? message : redact(message, secrets),
        });
        let retained = records
          .filter((event) => Date.parse(event.at) >= Date.now() - 30 * 86400000)
          .slice(-2000);
        while (Buffer.byteLength(JSON.stringify(retained, null, 2)) > EVENT_BYTES)
          retained = retained.slice(1);
        await writeJsonFileAtomic(
          join(this.directory(id), raw ? "raw/events.json" : "events.json"),
          retained,
          undefined,
          0o600,
        );
      }
    });
  }
  private async eventRecords(id: string, raw = false): Promise<EventRecord[]> {
    return z
      .array(EventRecordSchema)
      .parse(
        (await optionalJson(join(this.directory(id), raw ? "raw/events.json" : "events.json"))) ??
          [],
      )
      .map((event, index) => ({
        at: event.at,
        type: event.type,
        message: event.message,
        sequence: event.sequence ?? index + 1,
      }));
  }
  async events(
    id: string,
    options: Omit<EventPageOptions, "cursor" | "limit"> = {},
  ): Promise<ProcessEvent[]> {
    const since = sinceTime(options.since);
    const secrets = await this.secrets(id);
    return (await this.eventRecords(id))
      .filter(
        (event) =>
          Date.parse(event.at) >= Math.max(since, Date.now() - 30 * 86400000) &&
          (!options.type || event.type === options.type),
      )
      .map(({ at, type, message }) => ({
        at,
        type: redact(type, secrets),
        message: redact(message, secrets),
      }));
  }
  async eventsPage(
    id: string,
    options: EventPageOptions = {},
  ): Promise<{ events: ProcessEvent[]; cursor: string }> {
    const limit = pageLimit(options.limit ?? 200);
    const since = sinceTime(options.since);
    const context = {
      kind: "events" as const,
      id,
      stream: options.type ?? "",
      since: options.since ?? "",
    };
    let position = options.cursor ? decodeCursor(options.cursor, context).position : 0;
    const events: ProcessEvent[] = [];
    const secrets = await this.secrets(id);
    for (const event of await this.eventRecords(id)) {
      if (event.sequence <= position) continue;
      position = event.sequence;
      if (
        Date.parse(event.at) < Math.max(since, Date.now() - 30 * 86400000) ||
        (options.type && event.type !== options.type)
      )
        continue;
      events.push({
        at: event.at,
        type: redact(event.type, secrets),
        message: redact(event.message, secrets),
      });
      if (events.length === limit) break;
    }
    return { events, cursor: encodeCursor({ ...context, position, inode: 0 }) };
  }
  async logs(
    id: string,
    cursor?: string,
    limit = 200,
    stream: LogStream = "all",
    since?: string,
  ): Promise<{ logs: string; cursor: string }> {
    pageLimit(limit);
    const time = sinceTime(since);
    if (!["all", "stdout", "stderr"].includes(stream)) throw new Error("Invalid log stream");
    const context = { kind: "logs" as const, id, stream, since: since ?? "" };
    let point: Cursor | undefined;
    if (cursor) {
      if (/^\d+:\d+$/.test(cursor)) {
        const [inode, position] = cursor.split(":").map(Number);
        point = { ...context, inode: inode!, position: position! };
        if (!Number.isSafeInteger(point.inode) || !Number.isSafeInteger(point.position))
          throw new Error("Invalid log cursor");
      } else point = decodeCursor(cursor, context);
    }
    const base = join(this.directory(id), stream === "all" ? "output.log" : `${stream}.log`);
    const files = await readLogFiles(base);
    if (!files.length) {
      if (point?.inode)
        throw new Error("Log cursor expired; retained history no longer contains it");
      return { logs: "", cursor: encodeCursor({ ...context, inode: 0, position: 0 }) };
    }
    // Without a time filter the first request is a tail over all retained files.
    const page = readLogPage(files, logStart(files, point, !point && !since, limit), limit, time);
    return {
      logs: redact(page.text, await this.secrets(id)),
      cursor: encodeCursor({ ...context, inode: page.inode, position: page.position }),
    };
  }
}
