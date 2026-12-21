import path from "node:path";
import type { PaseoApi } from "@getpaseo/plugin/server";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  DAEMON_SHUTDOWN_CANCEL_REASON,
  recoveryAudit,
  recoveryChanged,
  recoveryDecide,
  recoveryGet,
  recoverySave,
} from "../../shared/recovery.js";
import { workbenchDirectory } from "../store.js";
import { RecoveryEngine } from "./service.js";

export function contributeRecovery(
  server: PluginServerContext,
  startupPaseo?: PaseoApi,
): () => void {
  const engine = new RecoveryEngine(
    path.join(workbenchDirectory(server), "recovery.json"),
    server.native,
  );
  const subscriptions = new Set<() => void>();
  let stopped = false;
  let boot: Promise<void> | undefined;
  const initialize = (paseo: PaseoApi) => {
    if (stopped) return Promise.resolve();
    return (boot ??= engine.track(engine.audit(paseo)).catch((error: unknown) => {
      boot = undefined;
      throw error;
    }));
  };
  server.handle(recoveryGet, async (_input, { paseo }) => {
    await initialize(paseo);
    return engine.snapshot();
  });
  server.handle(recoverySave, async (input, { paseo }) => {
    await engine.configure(input);
    await initialize(paseo);
    return engine.snapshot();
  });
  server.handle(recoveryAudit, async (_input, { paseo }) => {
    await initialize(paseo);
    await engine.track(engine.audit(paseo));
    return engine.snapshot();
  });
  server.handle(recoveryDecide, async (input, { paseo }) => {
    await initialize(paseo);
    await engine.decide(input.id, input.action, paseo);
    return engine.snapshot();
  });
  server.handle(recoveryChanged, (_input, context) => {
    if (stopped || context.signal.aborted) return;
    const push = (snapshot: Parameters<typeof context.push>[0]) => {
      if (!stopped && !context.signal.aborted) void context.push(snapshot).catch(() => {});
    };
    const unsubscribe = engine.subscribe(push);
    const release = () => {
      unsubscribe();
      subscriptions.delete(release);
      context.signal.removeEventListener("abort", release);
    };
    subscriptions.add(release);
    context.signal.addEventListener("abort", release, { once: true });
    void initialize(context.paseo)
      .then(() => engine.snapshot())
      .then(push)
      .catch(() => {});
  });
  const hooks = [
    // Never wait on an open request: recovery send may itself require an agent open.
    server.addHook("agent.open.before", async (_event, { paseo }) => {
      void initialize(paseo).catch(() => {});
    }),
    server.addHook("workspace.create.after", (_event, { paseo }) => initialize(paseo)),
    server.addHook("agent.create.after", (_event, { paseo }) => initialize(paseo)),
    server.addHook("agent.turn.before", async (event, { paseo }) => {
      await initialize(paseo);
      if (!stopped) await engine.track(engine.before(event, paseo));
    }),
    server.addHook("agent.turn.after", async (event, { paseo }) => {
      await initialize(paseo);
      if (!stopped) await engine.track(engine.after(event));
    }),
    server.addHook("agent.archive.after", async (event, { paseo }) => {
      await initialize(paseo);
      if (!stopped) await engine.track(engine.unavailable(event.agent.id, "agent_archived"));
    }),
    server.addHook("agent.close.after", async (event, { paseo }) => {
      await initialize(paseo);
      if (!stopped && event.reason !== DAEMON_SHUTDOWN_CANCEL_REASON)
        await engine.track(engine.unavailable(event.agent.id, "agent_closed"));
    }),
  ];
  if (startupPaseo)
    void initialize(startupPaseo).catch((error: unknown) => {
      console.error("Recovery startup audit failed", error);
    });
  return () => {
    stopped = true;
    hooks.forEach((release) => release());
    subscriptions.forEach((release) => release());
    void engine.close().catch(() => {});
  };
}
