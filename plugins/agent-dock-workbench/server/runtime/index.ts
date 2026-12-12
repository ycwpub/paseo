import path from "node:path";
import { homedir } from "node:os";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "@getpaseo/plugin/server";
import { RuntimeService } from "./service.js";
import { KeepAwake } from "./keep-awake.js";
import { Autostart } from "./autostart.js";
import { workbenchDirectory } from "../store.js";
import {
  deferredOptionsRpc,
  keepAwakeRpc,
  runtimeStateRpc,
  autostartSetRpc,
  autostartStatusRpc,
} from "../../shared/runtime.js";

export function contributeRuntime(server: PluginServerContext): () => void {
  const runtime = new RuntimeService(workbenchDirectory(server));
  const awake = new KeepAwake();
  const daemonHome = server.dataDirectory
    ? path.resolve(server.dataDirectory, "../../..")
    : process.env.PASEO_HOME || path.join(homedir(), ".paseo");
  const autostart = new Autostart(daemonHome);
  const subscriptions = new Map<string, () => void>();
  const state = async () => ({
    ...(await runtime.state()),
    keepAwakeSupported: awake.supported,
    keepAwakeActive: awake.active,
  });
  const watch = async (agentId: string, paseo: PaseoApi) => {
    if (subscriptions.has(agentId)) return;
    const subscription = paseo.agents.ref(agentId).timeline.subscribe(({ event }) => {
      if (
        event.type === "timeline" &&
        event.item.type === "assistant_message" &&
        event.item.text.trim()
      ) {
        runtime.firstToken(agentId, event.turnId ?? null, Date.now());
      }
    });
    subscriptions.set(agentId, subscription);
    try {
      await subscription.ready;
    } catch (error) {
      subscription();
      subscriptions.delete(agentId);
      throw error;
    }
  };
  server.handle(runtimeStateRpc, state);
  server.handle(autostartStatusRpc, () => autostart.status());
  server.handle(autostartSetRpc, (input) => autostart.set(input.enabled, input.entrypoint));
  server.handle(deferredOptionsRpc, async ({ action, agentId, options }, { paseo }) => {
    if (action === "cancel") {
      await runtime.cancel(agentId);
      return null;
    }
    const agent = paseo.agents.ref(agentId);
    if (!(await agent.refresh())) throw new Error("会话不存在。");
    await runtime.defer(agentId, options);
    if (!agent.activeTurn) await runtime.applyDeferred(agentId, (patch) => agent.setOptions(patch));
    return (await runtime.state()).deferred.find((item) => item.agentId === agentId) ?? null;
  });
  server.handle(keepAwakeRpc, async (input) => {
    await awake.set(input.enabled, input.keepDisplay);
    await runtime.store.update((draft) => {
      draft.keepAwake = input;
      draft.revision++;
    });
    return state();
  });
  const hooks = [
    server.addHook("agent.open.before", async ({ request }, { paseo }) => {
      await watch(request.agentId, paseo);
      request.env.PASEO_AGENT_DAEMON_HOME = daemonHome;
      return request;
    }),
    server.addHook("agent.turn.before", async ({ agent, turnId }, { paseo }) => {
      runtime.begin(agent.id, turnId);
      await watch(agent.id, paseo);
    }),
    server.addHook("agent.turn.after", async ({ agent, turnId }, { paseo }) => {
      const ref = paseo.agents.ref(agent.id);
      await ref.refresh();
      await runtime.finish(agent.id, turnId, Date.now(), ref.lastUsage?.outputTokens);
      await runtime.applyDeferred(agent.id, (patch) => ref.setOptions(patch));
    }),
    server.addHook("agent.close.after", async ({ agent }) => {
      subscriptions.get(agent.id)?.();
      subscriptions.delete(agent.id);
    }),
  ];
  void runtime
    .state()
    .then((saved) => awake.set(saved.keepAwake.enabled, saved.keepAwake.keepDisplay))
    .catch((error) =>
      console.error("恢复防休眠失败", error instanceof Error ? error.message : String(error)),
    );
  return () => {
    hooks.forEach((cleanup) => cleanup());
    subscriptions.forEach((cleanup) => cleanup());
    awake.close();
  };
}
