import { randomUUID } from "node:crypto";
import path from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  notificationsChanged,
  notificationsGet,
  notificationsManual,
  notificationsPresence,
  notificationsSave,
  notificationsTest,
  type NotificationEvent,
} from "../../shared/notifications.js";
import { workbenchDirectory } from "../store.js";
import { NotificationEngine, notificationOrigin } from "./service.js";

export function contributeNotifications(server: PluginServerContext): () => void {
  const engine = new NotificationEngine(
    path.join(workbenchDirectory(server), "notifications.json"),
    (request) => server.notifications.send(request),
    server.native,
  );
  const started = new Map<string, number>();
  const subscriptions = new Set<() => void>();
  let stopped = false;
  server.handle(notificationsGet, () => engine.snapshot());
  server.handle(notificationsSave, async (input) => {
    await engine.updateConfig(input);
    return engine.snapshot();
  });
  server.handle(notificationsManual, async (input) => ({
    status: await engine.emit({
      ...input,
      id: randomUUID(),
      title: "Paseo 主动提醒",
      turnId: null,
      kind: "notify",
      origin: "normal",
      at: Date.now(),
      batchCount: 1,
    }),
  }));
  server.handle(notificationsTest, (input) => engine.test(input.channel));
  server.handle(notificationsPresence, (input) => {
    engine.presence(input.clientId, input.focused);
    return { accepted: !stopped };
  });
  server.handle(notificationsChanged, (_input, context) => {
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
    void engine
      .snapshot()
      .then(push)
      .catch(() => {});
  });
  const hooks = [
    server.addHook("agent.turn.before", async (event) => {
      if (event.turnId) started.set(`${event.agent.id}:${event.turnId}`, Date.now());
    }),
    server.addHook("agent.turn.after", async (event, context) => {
      if (stopped) return;
      const key = `${event.agent.id}:${event.turnId}`;
      const start = started.get(key);
      started.delete(key);
      let text = {
        completed: "任务已完成",
        failed: "任务执行失败，请查看会话",
        canceled: "任务已停止",
      }[event.outcome.kind];
      if (event.turnId && event.outcome.kind === "completed") {
        try {
          const page = await context.paseo.agents.ref(event.agent.id).timeline.refetch({
            direction: "tail",
            limit: 1,
            wholeTurns: true,
          });
          const last = page.entries
            .toReversed()
            .find(
              (entry) => entry.turnId === event.turnId && entry.item.type === "assistant_message",
            );
          if (last?.item.type === "assistant_message") text = last.item.text.slice(0, 10000);
        } catch {
          /* A summary failure must not hide the actual turn outcome. */
        }
      }
      if (stopped) return;
      const notification: NotificationEvent = {
        id: randomUUID(),
        agentId: event.agent.id,
        turnId: event.turnId,
        title: event.agent.title ?? "Paseo 任务",
        text,
        kind: event.outcome.kind,
        origin: notificationOrigin(event.agent),
        ...(start === undefined ? {} : { durationMs: Date.now() - start }),
        at: Date.now(),
        urgent: false,
        ask: false,
        batchCount: 1,
      };
      await engine.emit(notification);
    }),
    server.addHook("agent.permission.before", async (event) => {
      if (stopped) return;
      await engine.emit({
        id: randomUUID(),
        agentId: event.agent.id,
        turnId: null,
        title: event.agent.title ?? "Paseo 任务",
        text: "任务正在等待你的授权，请打开会话处理。",
        kind: "waiting_approval",
        origin: notificationOrigin(event.agent),
        at: Date.now(),
        urgent: false,
        ask: true,
        batchCount: 1,
      });
    }),
    server.addHook("agent.close.after", async (event) => {
      for (const key of started.keys())
        if (key.startsWith(`${event.agent.id}:`)) started.delete(key);
    }),
  ];
  return () => {
    stopped = true;
    hooks.forEach((release) => release());
    subscriptions.forEach((release) => release());
    started.clear();
    void engine.close().catch(() => {});
  };
}
