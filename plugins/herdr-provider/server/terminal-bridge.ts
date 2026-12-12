import { spawnProcess } from "@getpaseo/plugin/server";
import { StringDecoder } from "node:string_decoder";
import { setInterval, clearInterval } from "node:timers";
import { z } from "zod";
import { HerdrError } from "./socket.js";

export type TerminalFrame =
  | { type: "ready"; transport: "herdr-cli-stream" | "herdr-socket-fallback" }
  | { type: "output"; data: string }
  | { type: "exit"; exitCode: number }
  | { type: "error"; message: string };
export interface TerminalHandle {
  write(data: string): Promise<void>;
  resize(cols: number, rows: number): Promise<void>;
  close(): void;
}
export interface TerminalOptions {
  paneId: string;
  command?: string;
  args?: readonly string[];
  env?: Record<string, string>;
  socketPath?: string;
  sessionName?: string;
  mode?: "control" | "observe";
  onFrame(frame: TerminalFrame): void;
  client?: { request(method: string, params?: Record<string, unknown>): Promise<unknown> };
  fallbackPollMs?: number;
}

/** Session-bound transport; never accepts socket paths or pane IDs from RPC input. */
export function attachHerdrTerminal(options: TerminalOptions): TerminalHandle {
  let closed = false;
  let fallback = false;
  let polling = false;
  let lastText: string | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  const send = (frame: TerminalFrame) => {
    if (!closed) options.onFrame(frame);
  };
  const control = () => {
    if (closed) throw new HerdrError("closed", "Terminal attachment is closed");
    if (options.mode === "observe")
      throw new HerdrError("read_only", "Observe terminal is read-only");
  };
  const poll = async () => {
    if (closed || polling || !options.client) return;
    polling = true;
    try {
      const response = z.object({ read: z.object({ text: z.string() }) }).parse(
        await options.client.request("pane.read", {
          pane_id: options.paneId,
          source: "visible",
          format: "ansi",
          strip_ansi: false,
        }),
      );
      if (lastText !== response.read.text) {
        lastText = response.read.text;
        send({ type: "output", data: `\x1b[2J\x1b[H${lastText.replace(/\r?\n/g, "\r\n")}` });
      }
    } catch {
      send({ type: "error", message: "Herdr terminal snapshot failed" });
    } finally {
      polling = false;
    }
  };
  const startFallback = () => {
    if (closed) return;
    if (!options.client) {
      send({ type: "error", message: "Herdr CLI unavailable; no socket fallback" });
      send({ type: "exit", exitCode: 1 });
      closed = true;
      return;
    }
    fallback = true;
    send({ type: "ready", transport: "herdr-socket-fallback" });
    void poll();
    timer = setInterval(() => void poll(), options.fallbackPollMs ?? 250);
  };
  const child = spawnProcess(
    options.command ?? "herdr",
    [
      ...(options.args ?? []),
      ...(options.sessionName ? ["--session", options.sessionName] : []),
      "terminal",
      "session",
      options.mode ?? "control",
      options.paneId,
      ...(options.mode === "observe" ? [] : ["--takeover"]),
    ],
    {
      stdio: "pipe",
      env: {
        ...process.env,
        ...options.env,
        ...(options.socketPath ? { HERDR_SOCKET_PATH: options.socketPath } : {}),
      },
    },
  );
  const decoder = new StringDecoder("utf8");
  const terminalDecoder = new StringDecoder("utf8");
  const stderrDecoder = new StringDecoder("utf8");
  let buffer = "";
  const parseFrame = (line: string) => {
    if (!line.trim()) return;
    try {
      const msg = z
        .object({
          type: z.string().optional(),
          event: z.string().optional(),
          bytes: z.string().optional(),
          data: z.string().optional(),
          payload: z
            .object({ bytes: z.string().optional(), data: z.string().optional() })
            .optional(),
          text: z.string().optional(),
        })
        .parse(JSON.parse(line));
      if (msg.type === "terminal.frame" || msg.event === "terminal.frame") {
        const bytes = msg.bytes ?? msg.data ?? msg.payload?.bytes ?? msg.payload?.data;
        if (bytes) {
          const data = terminalDecoder.write(Buffer.from(bytes, "base64"));
          if (data) send({ type: "output", data });
        }
      } else if (msg.text) send({ type: "output", data: msg.text });
    } catch {
      send({ type: "output", data: `${line}\r\n` });
    }
  };
  child.once("spawn", () => send({ type: "ready", transport: "herdr-cli-stream" }));
  child.once("error", (error) => {
    if ("code" in error && error.code === "ENOENT") startFallback();
    else {
      send({ type: "error", message: "Herdr terminal process failed" });
      send({ type: "exit", exitCode: 1 });
      closed = true;
    }
  });
  child.stdout.on("data", (chunk: Buffer) => {
    if (closed) return;
    buffer += decoder.write(chunk);
    if (buffer.length > 2 * 1024 * 1024) {
      send({ type: "error", message: "Herdr terminal frame exceeds limit" });
      send({ type: "exit", exitCode: 1 });
      handle.close();
      return;
    }
    let index: number;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      parseFrame(line);
    }
  });
  child.stderr.on("data", (chunk: Buffer) =>
    send({ type: "output", data: `\r\n[herdr] ${stderrDecoder.write(chunk)}` }),
  );
  child.once("close", (code) => {
    if (fallback || closed) return;
    parseFrame(buffer + decoder.end());
    const data = terminalDecoder.end() + stderrDecoder.end();
    if (data) send({ type: "output", data });
    send({ type: "exit", exitCode: code ?? 1 });
    closed = true;
  });
  child.stdin.on("error", () => {
    send({ type: "error", message: "Herdr terminal input closed" });
  });
  const writeFrame = (frame: unknown) =>
    new Promise<void>((resolve, reject) => {
      if (!child.stdin.writable || child.stdin.writableLength > 1024 * 1024) {
        reject(new HerdrError("backpressure", "Herdr terminal input unavailable or overloaded"));
        return;
      }
      child.stdin.write(`${JSON.stringify(frame)}\n`, (error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  const handle: TerminalHandle = {
    async write(data) {
      control();
      if (Buffer.byteLength(data) > 65536)
        throw new HerdrError("input_limit", "Terminal input exceeds limit");
      if (!fallback)
        return writeFrame({ type: "terminal.input", bytes: Buffer.from(data).toString("base64") });
      const key = new Map([
        ["\x03", "ctrl+c"],
        ["\x1b", "esc"],
        ["\r", "enter"],
        ["\n", "enter"],
      ]).get(data);
      await options.client?.request(key ? "pane.send_keys" : "pane.send_text", {
        pane_id: options.paneId,
        ...(key ? { keys: [key] } : { text: data }),
      });
    },
    async resize(cols, rows) {
      control();
      if (
        !Number.isInteger(cols) ||
        !Number.isInteger(rows) ||
        cols < 1 ||
        rows < 1 ||
        cols > 1000 ||
        rows > 1000
      )
        throw new HerdrError("invalid_size", "Invalid terminal resize dimensions");
      if (fallback)
        throw new HerdrError("unsupported", "Herdr socket fallback does not support resize");
      return writeFrame({ type: "terminal.resize", cols, rows });
    },
    close() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      if (child.pid !== undefined && child.pid > 0) child.kill("SIGTERM");
    },
  };
  return handle;
}
