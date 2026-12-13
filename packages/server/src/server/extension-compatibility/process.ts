import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { z } from "zod";
import { once } from "node:events";
import {
  assertBoundedJson,
  type ExtensionManifest,
} from "../../../../protocol/src/extension-compatibility.js";
import { restrictedCommand } from "./sandbox.js";
import { contributionVersions, validateContributions } from "./authority.js";

const envelope = z.object({
  jsonrpc: z.literal("2.0").optional(),
  id: z.union([z.string().max(128), z.number().int()]).optional(),
  method: z.string().max(128).optional(),
  event: z.string().max(128).optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z
    .object({
      code: z.union([z.number().int(), z.string().max(128)]).optional(),
      message: z.string().max(2048),
    })
    .optional(),
});
interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  clear: () => void;
}
export class ExtensionProcess {
  private child?: ChildProcessWithoutNullStreams;
  private buffer = Buffer.alloc(0);
  private readonly pending = new Map<number, Pending>();
  private sequence = 0;
  private closing = false;
  private closePromise?: Promise<void>;
  private initialized = false;
  private starting = false;
  private negotiated?: Set<string>;
  private incoming = 0;
  constructor(
    private readonly options: {
      manifest: ExtensionManifest;
      executable: string;
      args: string[];
      readPaths: string[];
      dialect?: "persona" | "jsonrpc";
      initialize?: { config?: unknown; granted?: unknown; active?: Record<string, string[]> };
      prepare?: () => Promise<{ dispose: () => Promise<void> }>;
      timeoutMs?: number;
      broker?: (method: string, params: unknown) => Promise<unknown>;
    },
  ) {
    validateContributions(options.manifest);
  }
  private prepared?: { dispose: () => Promise<void> };
  private disposing?: Promise<void>;
  async start(): Promise<void> {
    if (this.child || this.closing || this.starting)
      throw new Error("Extension already started or closed");
    this.starting = true;
    this.prepared = await this.options.prepare?.();
    if (this.closing) {
      await this.dispose();
      throw new Error("Extension closed during preparation");
    }
    let command;
    try {
      command = await restrictedCommand(
        this.options.executable,
        this.options.args,
        this.options.readPaths,
      );
    } catch (error) {
      await this.dispose();
      throw error;
    }
    if (this.closing) {
      await this.dispose();
      throw new Error("Extension closed during startup");
    }
    this.child = spawn(command.executable, command.args, {
      env: command.env,
      cwd: command.cwd,
      stdio: "pipe",
      detached: true,
    });
    this.child.stdout.on("data", (bytes: Buffer) => this.receive(bytes));
    // Drain bounded diagnostics without exposing arbitrary stderr or tokens to clients.
    this.child.stderr.on("data", () => {});
    this.child.on("error", (e) => this.fail(e));
    this.child.on("exit", () => {
      this.fail(new Error("Extension exited; in-flight outcome unknown"));
      void this.dispose().catch(() => {});
    });
    const identity = z
      .object({
        protocol: z.literal(1),
        id: z.literal(this.options.manifest.id),
        version: z.literal(this.options.manifest.version),
      })
      .passthrough();
    try {
      const reply = await this.call("initialize", {
        protocol: 1,
        extension: {
          id: this.options.manifest.id,
          version: this.options.manifest.version,
        },
        ...(this.options.dialect === "persona"
          ? {
              hub: { build: 0, extension_points: { ...contributionVersions, ui: 15 } },
              config: this.options.initialize?.config ?? {},
              granted: this.options.initialize?.granted ?? {},
              active: this.options.initialize?.active ?? {},
            }
          : { points: contributionVersions }),
      });
      const accepted = identity.parse(reply);
      if (this.options.dialect === "persona" && accepted.contributes !== undefined) {
        this.negotiate(accepted.contributes);
      }
      this.initialized = true;
    } catch (e) {
      await this.close();
      throw e;
    }
  }
  private negotiate(value: unknown): void {
    const contributions = z.record(z.string(), z.unknown()).parse(value);
    this.negotiated = new Set();
    for (const [point, items] of Object.entries(contributions)) {
      const normalized = point === "channel" ? "channels" : point;
      if (!Array.isArray(items))
        throw new Error("Persona negotiated contributions must be typed arrays");
      if (!this.options.manifest.contributes.some((c) => c.point === normalized))
        throw new Error("Persona negotiated point denied");
      for (const raw of items) {
        const item = z.object({ id: z.string() }).passthrough().parse(raw);
        const key = `${normalized}:${item.id}`;
        if (
          !this.options.manifest.contributes.some((c) => `${c.point}:${c.id}` === key) ||
          this.negotiated.has(key)
        )
          throw new Error("Persona negotiated contribution denied");
        this.negotiated.add(key);
      }
    }
  }
  assertContribution(key: string): void {
    if (
      !this.initialized ||
      !this.options.manifest.contributes.some((c) => `${c.point}:${c.id}` === key) ||
      (this.negotiated && !this.negotiated.has(key))
    )
      throw new Error("Extension negotiated contribution denied");
  }
  call(method: string, params: unknown, signal?: AbortSignal): Promise<unknown> {
    if (!this.child || this.closing || (!this.initialized && method !== "initialize"))
      return Promise.reject(new Error("Extension not ready"));
    if (this.pending.size >= 64 || method.length > 128 || signal?.aborted)
      return Promise.reject(new Error("Extension canceled or backpressure"));
    assertBoundedJson(params);
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const cancel = () => {
        try {
          this.send({
            jsonrpc: "2.0",
            ...(this.options.dialect === "persona"
              ? { event: "rpc.cancel" }
              : { method: "$/cancelRequest" }),
            params: { id: this.options.dialect === "persona" ? String(id) : id },
          });
        } catch {
          /* Closing is also cancellation. */
        }
        settle(new Error("Extension request canceled; outcome unknown"));
      };
      const settle = (error: Error) => {
        const p = this.pending.get(id);
        if (p) {
          this.pending.delete(id);
          p.clear();
          reject(error);
        }
      };
      const timer = setTimeout(
        () => {
          cancel();
        },
        Math.min(30000, Math.max(100, this.options.timeoutMs ?? 10000)),
      );
      this.pending.set(id, {
        resolve,
        reject,
        clear: () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", cancel);
        },
      });
      signal?.addEventListener("abort", cancel, { once: true });
      try {
        this.send({ jsonrpc: "2.0", id, method, params });
      } catch (e) {
        settle(e instanceof Error ? e : new Error("Write failure"));
      }
    });
  }
  private send(value: unknown): void {
    if (this.options.dialect === "persona" && value && typeof value === "object") {
      const { jsonrpc: _jsonrpc, ...frame } = value as Record<string, unknown>;
      if (frame.id !== undefined) frame.id = String(frame.id);
      if (frame.error && typeof frame.error === "object") {
        const e = frame.error as Record<string, unknown>;
        if (e.code !== undefined) e.code = String(e.code);
      }
      value = frame;
    }
    const line = `${JSON.stringify(value)}\n`;
    if (
      !this.child ||
      this.closing ||
      Buffer.byteLength(line) > 1024 * 1024 ||
      this.child.stdin.writableLength > 1024 * 1024
    )
      throw new Error("Extension output backpressure");
    this.child.stdin.write(line, (error) => {
      if (error) this.fail(error);
    });
  }
  private receive(bytes: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, bytes]);
    if (this.buffer.length > 1024 * 1024) {
      this.fail(new Error("Extension frame exceeds bounds"));
      void this.close();
      return;
    }
    let newline: number;
    while ((newline = this.buffer.indexOf(10)) >= 0) {
      const frame = this.buffer.subarray(0, newline);
      this.buffer = this.buffer.subarray(newline + 1);
      try {
        const raw: unknown = JSON.parse(frame.toString("utf8"));
        assertBoundedJson(raw);
        const message = envelope.parse(raw);
        if (message.method) {
          void this.reverse(message);
          continue;
        }
        const id =
          this.options.dialect === "persona" &&
          typeof message.id === "string" &&
          /^[1-9][0-9]*$/.test(message.id)
            ? Number(message.id)
            : message.id;
        const p = typeof id === "number" ? this.pending.get(id) : undefined;
        if (!p) continue;
        this.pending.delete(id as number);
        p.clear();
        if (message.error)
          p.reject(new Error(`Extension RPC ${message.error.code}: ${message.error.message}`));
        else if (Object.hasOwn(message, "result")) p.resolve(message.result);
        else p.reject(new Error("Malformed extension response"));
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error("Invalid extension JSON-RPC"));
        void this.close();
        return;
      }
    }
  }
  private async reverse(message: z.infer<typeof envelope>): Promise<void> {
    if (message.id === undefined) return;
    if (++this.incoming > 32) {
      --this.incoming;
      this.fail(new Error("Host call backpressure"));
      void this.close();
      return;
    }
    try {
      if (!this.initialized || !message.method?.startsWith("host.") || !this.options.broker)
        throw new Error("Host method denied");
      const result = await this.options.broker(message.method, message.params);
      assertBoundedJson(result);
      this.send({ jsonrpc: "2.0", id: message.id, result });
    } catch {
      try {
        if (!this.closing)
          this.send({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32001, message: "Host operation denied or failed" },
          });
      } catch {
        this.fail(new Error("Host response write failure"));
      }
    } finally {
      --this.incoming;
    }
  }
  private fail(error: Error): void {
    this.initialized = false;
    for (const p of this.pending.values()) {
      p.clear();
      p.reject(error);
    }
    this.pending.clear();
  }
  close(): Promise<void> {
    return (this.closePromise ??= this.closeOnce());
  }
  private async closeOnce(): Promise<void> {
    this.closing = true;
    this.fail(new Error("Extension closed; outcome unknown"));
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      await this.dispose();
      return;
    }
    const kill = (signal: NodeJS.Signals) => {
      try {
        if (child.pid) process.kill(-child.pid, signal);
      } catch {
        child.kill(signal);
      }
    };
    const exited = once(child, "exit");
    const timer = setTimeout(() => kill("SIGKILL"), 500);
    try {
      kill("SIGTERM");
      await exited;
    } finally {
      clearTimeout(timer);
      await this.dispose();
    }
  }
  private dispose(): Promise<void> {
    if (this.disposing) return this.disposing;
    const prepared = this.prepared;
    this.prepared = undefined;
    return prepared ? (this.disposing = prepared.dispose()) : Promise.resolve();
  }
}
