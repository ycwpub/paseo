import { randomUUID } from "node:crypto";
import { createConnection, type Socket } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout, clearTimeout } from "node:timers";

export function resolveSocketPath(env: Readonly<Record<string, string>>): string {
  const base = env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config");
  return (
    env.HERDR_SOCKET_PATH?.trim() ||
    (env.HERDR_SESSION_NAME
      ? join(base, "herdr", "sessions", env.HERDR_SESSION_NAME, "herdr.sock")
      : join(base, "herdr", "herdr.sock"))
  );
}

export class HerdrError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export class HerdrSocket {
  private readonly sockets = new Set<Socket>();
  private closed = false;
  constructor(
    private readonly path: string,
    private readonly timeoutMs: number,
  ) {}

  request(
    method: string,
    params: Record<string, unknown> = {},
    timeout = this.timeoutMs,
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      this.stream(
        method,
        params,
        id,
        timeout,
        (value, finish) => {
          if (value.id !== id) return;
          if (value.error) {
            finish();
            reject(nativeError(value.error));
          } else if (value.result !== undefined) {
            finish();
            resolve(value.result);
          }
        },
        reject,
      );
    });
  }

  subscribe(
    paneId: string,
    onEvent: (event: Record<string, unknown>) => void,
    onError: (error: Error) => void,
  ): Promise<() => void> {
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      let subscribed = false;
      const stop = this.stream(
        "events.subscribe",
        {
          subscriptions: [
            { type: "pane.agent_status_changed", pane_id: paneId },
            { type: "pane.updated" },
            { type: "pane.closed" },
            { type: "pane.exited" },
          ],
        },
        id,
        this.timeoutMs,
        (value, finish, clearDeadline) => {
          if (value.id === id) {
            if (value.error) {
              finish();
              reject(nativeError(value.error));
              return;
            }
            if (value.result) {
              subscribed = true;
              clearDeadline();
              resolve(stop);
            }
          } else if (typeof value.event === "string") {
            if (value.event === "events_lost") {
              onEvent(value);
              return;
            }
            onEvent(value);
          }
        },
        (error) => {
          if (subscribed) onError(error);
          else reject(error);
        },
      );
    });
  }

  private stream(
    method: string,
    params: Record<string, unknown>,
    id: string,
    timeout: number,
    receive: (
      value: Record<string, unknown>,
      finish: () => void,
      clearDeadline: () => void,
    ) => void,
    fail: (error: Error) => void,
  ): () => void {
    if (this.closed) {
      fail(new HerdrError("closed", "Herdr connection is closed"));
      return () => {};
    }
    const socket = createConnection(this.path);
    this.sockets.add(socket);
    socket.setEncoding("utf8");
    let buffer = "";
    let ended = false;
    const clearDeadline = () => clearTimeout(timer);
    const finish = () => {
      if (ended) return;
      ended = true;
      clearDeadline();
      this.sockets.delete(socket);
      socket.destroy();
    };
    const error = (failure: Error) => {
      if (!ended) {
        finish();
        fail(failure);
      }
    };
    const timer = setTimeout(
      () => error(new HerdrError("timeout", `Herdr ${method} timed out`)),
      timeout,
    );
    socket.once("connect", () => socket.write(JSON.stringify({ id, method, params }) + "\n"));
    socket.on("data", (chunk) => {
      buffer += chunk;
      if (Buffer.byteLength(buffer) > 4 * 1024 * 1024) {
        error(new HerdrError("protocol", "Herdr response exceeds 4 MiB"));
        return;
      }
      let index: number;
      while ((index = buffer.indexOf("\n")) >= 0) {
        if (ended) break;
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        if (!line.trim()) continue;
        try {
          const value: unknown = JSON.parse(line);
          if (!value || typeof value !== "object" || Array.isArray(value))
            throw new Error("Invalid object");
          receive(value as Record<string, unknown>, finish, clearDeadline);
        } catch {
          error(new HerdrError("protocol", "Herdr returned invalid NDJSON"));
        }
      }
    });
    socket.on("error", () =>
      error(
        new HerdrError(
          "unavailable",
          `Herdr socket unavailable at ${this.path}; start an installed Herdr engine or configure HERDR_SOCKET_PATH.`,
        ),
      ),
    );
    socket.on("close", () => error(new HerdrError("disconnected", "Herdr socket disconnected")));
    return finish;
  }

  close(): void {
    this.closed = true;
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
  }
}

function nativeError(raw: unknown): Error {
  if (raw && typeof raw === "object") {
    const value = raw as Record<string, unknown>;
    return new HerdrError(
      typeof value.code === "string" ? value.code : "native_error",
      typeof value.message === "string" ? value.message : "Herdr RPC failed",
    );
  }
  return new HerdrError("protocol", "Herdr returned an invalid error");
}
