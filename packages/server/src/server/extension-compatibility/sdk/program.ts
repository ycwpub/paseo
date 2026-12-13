import { createInterface } from "node:readline";
import { z } from "zod";
import {
  assertBoundedJson,
  PersonaUIParamsSchema,
  PersonaShortcutRunSchema,
  type PersonaProtocolUIParams,
  type PersonaProtocolShortcutRunParams,
  type PersonaViewView,
  type PersonaProtocolShortcutResult,
} from "../../../../../protocol/src/extension-compatibility.js";
const frameSchema = z.object({
  id: z.string().max(128).optional(),
  method: z.string().max(128).optional(),
  event: z.string().max(128).optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.unknown().optional(),
});
export interface PersonaProgramContext {
  signal: AbortSignal;
  call: (method: string, params: unknown) => Promise<unknown>;
  notify: (event: string, params: unknown) => void;
}
export interface PersonaProgram {
  id: string;
  version: string;
  manifest: unknown;
  init?: (
    params: unknown,
    context: PersonaProgramContext,
  ) => Promise<Record<string, unknown> | void>;
  ui?: Record<
    string,
    (
      params: PersonaProtocolUIParams,
      context: PersonaProgramContext,
    ) => Promise<PersonaViewView> | PersonaViewView
  >;
  shortcuts?: Record<
    string,
    (
      params: PersonaProtocolShortcutRunParams,
      context: PersonaProgramContext,
    ) => Promise<PersonaProtocolShortcutResult> | PersonaProtocolShortcutResult
  >;
  namespaces?: Record<
    string,
    (method: string, params: unknown, context: PersonaProgramContext) => Promise<unknown>
  >;
}
/** Node program SDK for Persona's exact string-ID process framing. No ambient host authority. */
export function servePersonaProgram(
  program: PersonaProgram,
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream & { writableLength?: number } = process.stdout,
) {
  let initialized: Promise<void> | undefined;
  let accepting = true;
  const inflight = new Set<Promise<void>>();
  const controllers = new Map<string, AbortController>();
  const pending = new Map<
    string,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; clear: () => void }
  >();
  let sequence = 0,
    contributes: Record<string, unknown> | void;
  const send = (frame: unknown) => {
    assertBoundedJson(frame);
    const line = JSON.stringify(frame) + "\n";
    if ((output.writableLength ?? 0) > 1024 * 1024) throw new Error("Program output backpressure");
    output.write(line);
  };
  const context = (signal: AbortSignal): PersonaProgramContext => ({
    signal,
    notify: (event, params) => send({ event, params }),
    call: (method, params) => {
      if (
        !accepting ||
        signal.aborted ||
        pending.size >= 64 ||
        !/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/.test(method)
      )
        return Promise.reject(new Error("Program host call denied"));
      const id = `host-${++sequence}`;
      return new Promise((resolve, reject) => {
        const fail = () => {
          const p = pending.get(id);
          if (p) {
            pending.delete(id);
            p.clear();
            reject(new Error("Program host call canceled; outcome unknown"));
          }
        };
        const timer = setTimeout(fail, 10000);
        pending.set(id, {
          resolve,
          reject,
          clear: () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", fail);
          },
        });
        signal.addEventListener("abort", fail, { once: true });
        try {
          send({ id, method, params });
        } catch {
          fail();
        }
      });
    },
  });
  const request = async (
    method: string,
    params: unknown,
    ctx: PersonaProgramContext,
  ): Promise<unknown> => {
    if (method === "initialize") {
      z.object({ protocol: z.literal(1) }).parse(params);
      initialized ??= Promise.resolve().then(async () => {
        contributes = await program.init?.(params, ctx);
        return;
      });
      await initialized;
      return {
        protocol: 1,
        id: program.id,
        version: program.version,
        ...(contributes && Object.keys(contributes).length ? { contributes } : {}),
      };
    }
    if (method === "manifest") return program.manifest;
    if (method === "ping") return {};
    if (!initialized) throw new Error("Not initialized");
    await initialized;
    if (method === "ui.render") {
      const p = PersonaUIParamsSchema.parse(params);
      const handler = Object.hasOwn(program.ui ?? {}, p.contribution)
        ? program.ui![p.contribution]
        : undefined;
      if (!handler) throw new Error("No contribution");
      return handler(p, ctx);
    }
    if (method === "shortcut.run") {
      const p = PersonaShortcutRunSchema.parse(params);
      const handler = Object.hasOwn(program.shortcuts ?? {}, p.contribution)
        ? program.shortcuts![p.contribution]
        : undefined;
      if (!handler) throw new Error("No contribution");
      return handler(p, ctx);
    }
    const dot = method.indexOf(".");
    const name = method.slice(0, dot);
    const handler =
      dot > 0 && Object.hasOwn(program.namespaces ?? {}, name)
        ? program.namespaces![name]
        : undefined;
    if (!handler) throw new Error("Unknown method");
    return handler(method.slice(dot + 1), params, ctx);
  };
  const reader = createInterface({ input, crlfDelay: Infinity });
  reader.on("line", (line) => {
    if (!accepting) return;
    if (Buffer.byteLength(line) > 1024 * 1024) {
      accepting = false;
      reader.close();
      return;
    }
    let frame: z.infer<typeof frameSchema>;
    try {
      const value: unknown = JSON.parse(line);
      assertBoundedJson(value);
      frame = frameSchema.parse(value);
    } catch {
      accepting = false;
      reader.close();
      return;
    }
    if (frame.event === "rpc.cancel") {
      const canceled = z.object({ id: z.string() }).safeParse(frame.params);
      if (canceled.success) controllers.get(canceled.data.id)?.abort();
      return;
    }
    if (!frame.method && frame.id) {
      const p = pending.get(frame.id);
      if (p) {
        pending.delete(frame.id);
        p.clear();
        if (frame.error) p.reject(new Error("Host operation failed"));
        else if (Object.hasOwn(frame, "result")) p.resolve(frame.result);
        else p.reject(new Error("Malformed host reply"));
      }
      return;
    }
    if (!frame.method || !frame.id) return;
    if (inflight.size >= 32 || controllers.has(frame.id)) {
      accepting = false;
      reader.close();
      return;
    }
    const controller = new AbortController();
    controllers.set(frame.id, controller);
    const task = Promise.resolve()
      .then(() => request(frame.method!, frame.params, context(controller.signal)))
      .then(
        (result) => send({ id: frame.id, result: result ?? {} }),
        () =>
          send({ id: frame.id, error: { code: "failed", message: "Program operation failed" } }),
      );
    inflight.add(task);
    void task
      .finally(() => {
        inflight.delete(task);
        controllers.delete(frame.id!);
        controller.abort();
      })
      .catch(() => {
        accepting = false;
        reader.close();
      });
  });
  const abort = () => {
    accepting = false;
    for (const c of controllers.values()) c.abort();
    for (const p of pending.values()) {
      p.clear();
      p.reject(new Error("Program closed"));
    }
    pending.clear();
  };
  reader.on("close", abort);
  return {
    close: async () => {
      abort();
      reader.close();
      await Promise.allSettled(inflight);
    },
  };
}
