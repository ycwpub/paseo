import path from "node:path";
import type { PaseoApi } from "@getpaseo/plugin/server";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  routerGet,
  routerMutate,
  routerIngress,
  routerDryRun,
  routerWatch,
  routerHttpIngress,
  routerHttpDryRun,
} from "../../shared/router.js";
import { IngressError } from "./ingress.js";
import { workbenchDirectory } from "../store.js";
import { RouterService } from "./service.js";
export { createRouterHttpHandler } from "./http.js";
export {
  registerRouterSourceDriver,
  type RouterSourceDriver,
  type RouterSourceDriverContext,
} from "./drivers.js";
export { RouterService } from "./service.js";

const services = new Map<string, RouterService>();
export function getRouterService(paseo: PaseoApi, server?: PluginServerContext): RouterService {
  const directory = workbenchDirectory(server);
  let service = services.get(directory);
  if (!service) {
    service = new RouterService(path.join(directory, "router.json"), paseo);
    services.set(directory, service);
  }
  return service;
}

export function contributeRouter(server: PluginServerContext, startupPaseo?: PaseoApi): () => void {
  const active = new Set<RouterService>();
  let stopped = false;
  const get = (paseo: PaseoApi) => {
    if (stopped) throw new Error("路由服务已停止");
    const service = getRouterService(paseo, server);
    active.add(service);
    return service;
  };
  server.handle(routerGet, (_input, { paseo }) => get(paseo).snapshot());
  server.handle(routerIngress, (input, { paseo }) => get(paseo).ingest(input));
  server.handle(routerDryRun, (input, { paseo }) => get(paseo).dryRun(input));
  const httpError = (error: unknown) => ({
    ok: false as const,
    statusCode: error instanceof IngressError ? error.statusCode : 500,
    error: {
      code: error instanceof IngressError ? error.code : "INTERNAL_ERROR",
      message: error instanceof IngressError ? error.message : "事件处理失败，请查看路由诊断",
    },
  });
  server.handle(routerHttpIngress, async (input, { paseo }) => {
    try {
      const result = await get(paseo).ingest(input);
      return {
        ok: true as const,
        statusCode: result.duplicate ? (200 as const) : (202 as const),
        result,
      };
    } catch (error) {
      return httpError(error);
    }
  });
  server.handle(routerHttpDryRun, async (input, { paseo }) => {
    try {
      return {
        ok: true as const,
        statusCode: 200 as const,
        result: await get(paseo).dryRun(input),
      };
    } catch (error) {
      return httpError(error);
    }
  });
  server.handle(routerMutate, async (input, { paseo }) => {
    const service = get(paseo);
    switch (input.op) {
      case "source.save":
        await service.saveSource(input.source);
        break;
      case "source.enabled":
        await service.enabled(input.sourceId, input.enabled);
        break;
      case "source.heartbeat":
        await service.heartbeat(input.sourceId, input.checkpoint, input.error);
        break;
      case "router.pause":
        await service.pause(input.paused);
        break;
      case "router.open":
        await service.openRouter();
        break;
      case "router.tick":
        await service.tick();
        break;
      case "case.close":
        await service.closeCase(input.caseId, input.reason);
        break;
      case "case.reopen":
        await service.reopenCase(input.caseId);
        break;
      case "action.queue":
        await service.queueAction(input.action);
        break;
      case "action.confirm":
        await service.confirmAction(input.actionId, input.digest);
        break;
      case "action.retry":
        await service.confirmAction(input.actionId, input.digest, true);
        break;
      case "event.retry":
        await service.retryEvent(input.eventId);
        break;
    }
    return service.snapshot();
  });
  server.handle(routerWatch, (input, { paseo, push, signal }) => {
    const service = get(paseo);
    let revision = input.afterRevision,
      tail = Promise.resolve();
    const publish = () => {
      tail = tail
        .then(async () => {
          if (signal.aborted) return undefined;
          const state = await service.snapshot();
          if (state.revision >= revision) {
            await push(state);
            revision = state.revision + 1;
          }
          return undefined;
        })
        .catch((error) => console.error("路由订阅失败", String(error)));
    };
    const stop = service.subscribe(publish);
    signal.addEventListener("abort", stop, { once: true });
    publish();
  });
  const hook = server.addHook("agent.turn.after", async (_event, { paseo }) => {
    get(paseo);
  });
  const timer = setInterval(() => {
    for (const service of active)
      void service.tick().catch((error) => console.error("路由队列处理失败", String(error)));
  }, 1000);
  if (startupPaseo)
    void get(startupPaseo)
      .tick()
      .catch((error: unknown) => {
        console.error("Router startup queue processing failed", error);
      });
  return () => {
    if (stopped) return;
    stopped = true;
    hook();
    clearInterval(timer);
    active.forEach((service) => service.close());
    services.delete(workbenchDirectory(server));
  };
}
