import { expect, test } from "vitest";
import { LarkRelayQueueActions } from "./lark-relay-queue-actions.js";

function harness() {
  const relay = {
    agentId: "agent",
    botId: "bot",
    event: { messageId: "message", text: "original" },
  };
  const queues = new Map([["agent", [relay]]]);
  let now = 0;
  let expire = () => {};
  let changes = 0;
  let busy = true;
  let failSend = false;
  let revoked = false;
  let attempts = 0;
  const sends: Array<{ messageId: string; steer: boolean }> = [];
  const removed: string[] = [];
  let preparation = Promise.resolve();
  const actions = new LarkRelayQueueActions({
    queues,
    serialize: (_agentId, body) => {
      const current = preparation.catch(() => {}).then(body);
      preparation = current.then(
        () => undefined,
        () => undefined,
      );
      return current;
    },
    dispatch: async (item, steer) => {
      attempts++;
      if (revoked && item === relay) return "revoked" as const;
      if (failSend) throw new Error("send failed");
      sends.push({ messageId: item.event.messageId, steer });
      busy = true;
    },
    isBusy: () => busy,
    onRemoved: (item) => {
      removed.push(item.event.messageId);
    },
    changed: () => {
      changes += 1;
    },
    clock: {
      now: () => now,
      schedule: (callback) => {
        expire = callback;
        return () => {
          expire = () => {};
        };
      },
    },
    leaseTtlMs: 100,
  });
  return {
    actions,
    relay,
    queues,
    sends,
    removed,
    advance: (time: number) => {
      now = time;
      expire();
    },
    elapse: (time: number) => {
      now = time;
    },
    changes: () => changes,
    idle: () => {
      busy = false;
    },
    fail: () => {
      failSend = true;
    },
    recover: () => {
      failSend = false;
    },
    attempts: () => attempts,
    revoke: () => {
      revoked = true;
    },
  };
}

test("automatic drains do not retry a failed admission until an explicit retry action", async () => {
  const h = harness();
  h.idle();
  h.fail();
  await expect(h.actions.drain("agent")).rejects.toThrow("send failed");
  await h.actions.drain("agent");
  await h.actions.drain("agent");
  expect(h.attempts()).toBe(1);
  h.recover();
  await h.actions.mutate("agent", {
    type: "steer",
    botId: "bot",
    messageId: "message",
  });
  expect(h.attempts()).toBe(2);
  expect(h.queues.size).toBe(0);
});

test("terminal revoked-source skip removes the head under serialization and continues FIFO", async () => {
  const h = harness();
  const next = { ...h.relay, event: { messageId: "next", text: "next" } };
  h.queues.get("agent")!.push(next);
  h.revoke();
  h.idle();
  await h.actions.drain("agent");
  expect(h.sends).toEqual([{ messageId: "next", steer: false }]);
  expect(h.removed).toEqual(["message"]);
  expect(h.queues.size).toBe(0);
});

test("save acknowledges its updated row and released lease even when idle auto-drain fails", async () => {
  const h = harness();
  const target = { botId: "bot", messageId: "message" };
  const lease = await h.actions.mutate("agent", { type: "edit", ...target });
  h.idle();
  h.fail();
  await expect(
    h.actions.mutate("agent", {
      type: "save",
      ...target,
      token: lease.editToken!,
      text: "saved revision",
    }),
  ).resolves.toEqual({});
  expect(h.relay.event.text).toBe("saved revision");
  expect(h.actions.isEditing("agent", h.relay)).toBe(false);
  expect(h.queues.get("agent")).toEqual([h.relay]);
  h.actions.stop();
});

test("edit reserves an exact queue identity and exposes only editing in its snapshot", async () => {
  const h = harness();
  await expect(
    h.actions.mutate("other", { type: "edit", botId: "bot", messageId: "message" }),
  ).rejects.toThrow("not queued");
  const lease = await h.actions.mutate("agent", {
    type: "edit",
    botId: "bot",
    messageId: "message",
  });
  expect(lease).toEqual({ editToken: expect.any(String), expiresAt: "1970-01-01T00:00:00.100Z" });
  expect(h.actions.isEditing("agent", h.relay)).toBe(true);
  await expect(
    h.actions.mutate("agent", { type: "edit", botId: "bot", messageId: "message" }),
  ).rejects.toThrow("being edited");
  expect(h.changes()).toBe(1);
  h.actions.stop();
});

test.each(["save", "cancel"] as const)(
  "%s requires the lease token and releases the reservation",
  async (type) => {
    const h = harness();
    const target = { botId: "bot", messageId: "message" };
    const lease = await h.actions.mutate("agent", { type: "edit", ...target });
    await expect(
      h.actions.mutate("agent", { type, ...target, token: "wrong", text: "revised" }),
    ).rejects.toThrow("lease");
    await h.actions.mutate("agent", {
      type,
      ...target,
      token: lease.editToken!,
      text: "  revised\n",
    });
    expect(h.relay.event.text).toBe(type === "save" ? "  revised\n" : "original");
    expect(h.actions.isEditing("agent", h.relay)).toBe(false);
    h.actions.stop();
  },
);

test("renew extends a lease and automatic expiry publishes its release", async () => {
  const h = harness();
  const target = { botId: "bot", messageId: "message" };
  const lease = await h.actions.mutate("agent", { type: "edit", ...target });
  h.advance(50);
  expect(
    await h.actions.mutate("agent", { type: "renew", ...target, token: lease.editToken! }),
  ).toEqual({
    editToken: lease.editToken,
    expiresAt: "1970-01-01T00:00:00.150Z",
  });
  h.advance(150);
  await h.actions.drain("agent");
  expect(h.actions.isEditing("agent", h.relay)).toBe(false);
  await expect(
    h.actions.mutate("agent", { type: "save", ...target, token: lease.editToken!, text: "late" }),
  ).rejects.toThrow("lease");
  expect(h.relay.event.text).toBe("original");
  expect(h.changes()).toBe(3);
});

test.each(["cancel", "save", "expiry"] as const)(
  "%s resumes an idle leased head without losing its source",
  async (type) => {
    const h = harness();
    const target = { botId: "bot", messageId: "message" };
    const lease = await h.actions.mutate("agent", { type: "edit", ...target });
    h.idle();
    await h.actions.drain("agent");
    expect(h.sends).toEqual([]);
    if (type === "expiry") h.advance(100);
    else
      await h.actions.mutate("agent", { type, ...target, token: lease.editToken!, text: "saved" });
    await h.actions.drain("agent");
    expect(h.sends).toEqual([{ messageId: "message", steer: false }]);
    expect(h.queues.size).toBe(0);
    h.actions.stop();
  },
);

test("reorder applies only surviving known identities and preserves unseen appends", async () => {
  const h = harness();
  const second = { ...h.relay, event: { messageId: "second", text: "second" } };
  const appended = { ...h.relay, event: { messageId: "appended", text: "appended" } };
  h.queues.get("agent")!.push(second, appended);
  const target = { botId: "bot", messageId: "message" };
  await expect(
    h.actions.mutate("agent", { type: "reorder", order: [target, target] }),
  ).rejects.toThrow("Duplicate");
  await h.actions.mutate("agent", { type: "remove", ...target });
  await h.actions.mutate("agent", {
    type: "reorder",
    order: [{ botId: "bot", messageId: "second" }, target],
  });
  expect(h.queues.get("agent")).toEqual([second, appended]);
});

test("selected nonhead steer is consumed once and a failed send retains its row", async () => {
  const h = harness();
  const second = { ...h.relay, event: { messageId: "second", text: "second" } };
  h.queues.get("agent")!.push(second);
  const target = { botId: "bot", messageId: "second" };
  const attempts = await Promise.allSettled([
    h.actions.mutate("agent", { type: "steer", ...target }),
    h.actions.mutate("agent", { type: "steer", ...target }),
  ]);
  expect(attempts.map((attempt) => attempt.status)).toEqual(["fulfilled", "rejected"]);
  expect(h.sends).toEqual([{ messageId: "second", steer: true }]);
  expect(h.queues.get("agent")).toEqual([h.relay]);
  h.fail();
  await expect(
    h.actions.mutate("agent", { type: "steer", botId: "bot", messageId: "message" }),
  ).rejects.toThrow("send failed");
  expect(h.queues.get("agent")).toEqual([h.relay]);
});

test("expired-token cancel remains a no-op after consumption and cannot clear a newer lease", async () => {
  const h = harness();
  const target = { botId: "bot", messageId: "message" };
  const old = await h.actions.mutate("agent", { type: "edit", ...target });
  h.advance(100);
  await h.actions.drain("agent");
  const fresh = await h.actions.mutate("agent", { type: "edit", ...target });
  await h.actions.mutate("agent", { type: "cancel", ...target, token: old.editToken! });
  expect(h.actions.isEditing("agent", h.relay)).toBe(true);
  await expect(
    h.actions.mutate("agent", { type: "cancel", ...target, token: "wrong" }),
  ).rejects.toThrow("lease");
  h.idle();
  h.advance(200);
  await h.actions.drain("agent");
  expect(h.queues.size).toBe(0);
  await expect(
    h.actions.mutate("agent", { type: "cancel", ...target, token: fresh.editToken! }),
  ).resolves.toEqual({});
  await expect(
    h.actions.mutate("agent", {
      type: "save",
      ...target,
      token: fresh.editToken!,
      text: "too late",
    }),
  ).rejects.toThrow("not queued");
});

test("cancel detects expiry and resumes an idle head before the timer callback is serviced", async () => {
  const h = harness();
  const target = { botId: "bot", messageId: "message" };
  const lease = await h.actions.mutate("agent", { type: "edit", ...target });
  h.idle();
  h.elapse(100);
  await h.actions.mutate("agent", { type: "cancel", ...target, token: lease.editToken! });
  expect(h.sends).toEqual([{ messageId: "message", steer: false }]);
  expect(h.queues.size).toBe(0);
  h.actions.stop();
});

test("only explicit removal completes a task and repeated removal is idempotent", async () => {
  const h = harness();
  const target = { botId: "bot", messageId: "message" };
  const lease = await h.actions.mutate("agent", { type: "edit", ...target });
  await h.actions.mutate("agent", { type: "cancel", ...target, token: lease.editToken! });
  expect(h.removed).toEqual([]);
  await h.actions.mutate("agent", { type: "remove", ...target });
  expect(h.removed).toEqual(["message"]);
  await expect(h.actions.mutate("agent", { type: "remove", ...target })).resolves.toEqual({});
  expect(h.removed).toEqual(["message"]);
  await expect(h.actions.mutate("other-agent", { type: "remove", ...target })).rejects.toThrow(
    "not queued",
  );
  await expect(
    h.actions.mutate("agent", { type: "remove", botId: "other-bot", messageId: "message" }),
  ).rejects.toThrow("not queued");
  h.queues.set("agent", [
    { ...h.relay, event: { messageId: "steered", text: "steered" } },
    { ...h.relay, event: { messageId: "drained", text: "drained" } },
  ]);
  await h.actions.mutate("agent", { type: "steer", botId: "bot", messageId: "steered" });
  h.idle();
  await h.actions.drain("agent");
  expect(h.sends).toEqual([
    { messageId: "steered", steer: true },
    { messageId: "drained", steer: false },
  ]);
  expect(h.removed).toEqual(["message"]);
});
