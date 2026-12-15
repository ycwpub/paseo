import { expect, it, vi } from "vitest";
import { ProcessManagementSession } from "./session.js";
import { SessionDelivery } from "../session/owned-subscriptions/index.js";

it("correlates requests and returns service failures instead of losing responses", async () => {
  const messages: unknown[] = [];
  const handler = new ProcessManagementSession(
    {
      manage: async () => {
        throw new Error("token=private Port conflict");
      },
    },
    (message) => messages.push(message),
  );
  expect(handler.dispatch({ type: "ping" } as never)).toBeUndefined();
  await handler.dispatch({
    type: "process_management.manage.request",
    requestId: "r1",
    action: { type: "list" },
  });
  expect(messages).toEqual([
    {
      type: "process_management.manage.response",
      payload: { requestId: "r1", result: null, error: "token=[REDACTED] Port conflict" },
    },
  ]);
});
it("unsubscribes one modern source without disposing another source's watcher", async () => {
  vi.useFakeTimers();
  const first = {},
    second = {};
  let state = 0;
  const sent: { source: object; message: { type: string } }[] = [];
  const delivery = new SessionDelivery((source, message) => {
    sent.push({ source, message });
  });
  delivery.attach(first, true);
  delivery.attach(second, true);
  const handler = new ProcessManagementSession(
    {
      manage: async () => ({
        processes: [],
        capabilities: { platform: String(state), autoStart: false },
      }),
    },
    () => {},
  );
  const request = (requestId: string, subscribe: boolean) => ({
    type: "process_management.manage.request" as const,
    requestId,
    action: { type: "list" as const, subscribe },
  });
  try {
    const one = request("one", true);
    await delivery.request(first, one, async () => {
      await handler.dispatch(one, delivery, first);
    });
    const two = request("two", true);
    await delivery.request(second, two, async () => {
      await handler.dispatch(two, delivery, second);
    });
    const stop = request("stop", false);
    await delivery.request(first, stop, async () => {
      await handler.dispatch(stop, delivery, first);
    });
    state++;
    await vi.advanceTimersByTimeAsync(2000);
    const changes = sent.filter((entry) => entry.message.type === "process_management.changed");
    expect(changes).toHaveLength(1);
    expect(changes[0].source).toBe(second);
  } finally {
    handler.dispose();
    await delivery.close();
    vi.useRealTimers();
  }
});
it("pushes changed snapshots and releases observation without late completions", async () => {
  vi.useFakeTimers();
  let state = 0;
  const messages: unknown[] = [];
  const handler = new ProcessManagementSession(
    {
      manage: async () => ({
        processes: [],
        capabilities: { platform: String(state), autoStart: false },
      }),
    },
    (message) => messages.push(message),
  );
  try {
    await handler.dispatch({
      type: "process_management.manage.request",
      requestId: "sub",
      action: { type: "list", subscribe: true },
    });
    state++;
    await vi.advanceTimersByTimeAsync(2000);
    expect(messages).toContainEqual({
      type: "process_management.changed",
      payload: {
        subscriptionId: "sub",
        result: { processes: [], capabilities: { platform: "1", autoStart: false } },
      },
    });
    handler.dispose();
    state++;
    const count = messages.length;
    await vi.advanceTimersByTimeAsync(10000);
    expect(messages).toHaveLength(count);
  } finally {
    handler.dispose();
    vi.useRealTimers();
  }
});
