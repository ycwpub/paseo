import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createHerdrProvider, type HerdrTerminal } from "./server/provider.js";
import { terminal, terminalStream } from "./shared/terminal.js";
import type { TerminalHandle } from "./server/terminal-bridge.js";
import { createManagedHerdr } from "./server/managed.js";
import { managedOperation } from "./shared/managed.js";

export default function contribute(
  server: Pick<PluginServerContext, "registerProvider" | "handle">,
) {
  const terminals = new Map<string, HerdrTerminal>();
  const managed = createManagedHerdr();
  const lifetime = new AbortController();
  server.registerProvider(createHerdrProvider({ terminals, managed }));
  server.handle(managedOperation, (input) =>
    managed.run(input.operation, { signal: lifetime.signal }),
  );
  const cleanup = registerTerminals(server, terminals);
  return () => {
    lifetime.abort();
    cleanup();
  };
}

export function registerTerminals(
  server: Pick<PluginServerContext, "handle">,
  terminals: Map<string, HerdrTerminal>,
) {
  const streams = new Map<
    string,
    { sessionId: string; handle: TerminalHandle; stop(error?: Error): void }
  >();
  server.handle(terminalStream, async (input, context) => {
    if (context.signal.aborted) return;
    const endpoint = terminals.get(input.sessionId);
    if (!endpoint?.attach) throw new Error("No attached Herdr session");
    if (streams.has(input.attachmentId)) throw new Error("Terminal attachment already exists");
    let pendingBytes = 0;
    let queue = Promise.resolve();
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    let ended = false;
    let handle: TerminalHandle | undefined;
    const lifetime = new Promise<void>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    const stop = (error?: Error) => {
      if (ended) return;
      ended = true;
      streams.delete(input.attachmentId);
      context.signal.removeEventListener("abort", abort);
      handle?.close();
      if (error) reject(error);
      else resolve();
    };
    const abort = () => stop();
    handle = endpoint.attach(input.mode, (frame) => {
      if (ended) return;
      const bytes = frame.type === "output" ? Buffer.byteLength(frame.data) : 256;
      pendingBytes += bytes;
      if (pendingBytes > 2 * 1024 * 1024) {
        stop(new Error("Terminal subscriber cannot keep up"));
        return;
      }
      queue = queue
        .then(() => (ended ? undefined : context.push(frame)))
        .then(() => {
          pendingBytes -= bytes;
          if (frame.type === "exit") stop();
          return undefined;
        })
        .catch((error) =>
          stop(error instanceof Error ? error : new Error("Terminal stream delivery failed")),
        );
    });
    if (ended) {
      handle.close();
      await lifetime;
      return;
    }
    streams.set(input.attachmentId, { sessionId: input.sessionId, handle, stop });
    context.signal.addEventListener("abort", abort, { once: true });
    if (context.signal.aborted) stop();
    await lifetime;
  });
  server.handle(terminal, async (input) => {
    const attached = terminals.get(input.sessionId);
    if (!attached) throw new Error("No attached Herdr session");
    if (
      input.operation === "input" ||
      input.operation === "resize" ||
      input.operation === "detach"
    ) {
      const stream = streams.get(input.attachmentId);
      if (!stream || stream.sessionId !== input.sessionId)
        throw new Error("No owned terminal attachment");
      if (input.operation === "input") await stream.handle.write(input.data);
      else if (input.operation === "resize") await stream.handle.resize(input.cols, input.rows);
      else stream.stop();
      return {};
    }
    return attached(input);
  });
  return () => {
    for (const stream of streams.values()) stream.stop();
    terminals.clear();
  };
}
