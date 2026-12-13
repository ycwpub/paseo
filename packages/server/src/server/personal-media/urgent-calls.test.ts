import { afterEach, beforeEach, expect, test } from "vitest";
import { fixture } from "./test-fixture.js";
import { UrgentCallService, type UrgentCallPorts } from "./urgent-calls.js";

let f: Awaited<ReturnType<typeof fixture>>;
let service: UrgentCallService;
let dialed: string[];
let stopped: string[];
let fallbacks: string[];
let ports: UrgentCallPorts;
beforeEach(async () => {
  f = await fixture();
  dialed = [];
  stopped = [];
  fallbacks = [];
  ports = {
    dial: async (input) => {
      dialed.push(input.key);
      return { externalId: `phone-${dialed.length}` };
    },
    stop: async (input) => {
      stopped.push(input.externalId);
    },
    fallback: async (input) => {
      fallbacks.push(input.key);
      return { receiptId: "notification" };
    },
  };
  service = new UrgentCallService(f.store, ports);
  service.createRule({
    ownerId: "owner",
    id: "rule",
    enabled: true,
    timezone: "UTC",
    minSeverity: 5,
    maxAttempts: 2,
    dailyLimit: 2,
    spacingMs: 1000,
  });
});
afterEach(async () => {
  await f.close();
});
function create(id = "call") {
  return service.create({
    ownerId: "owner",
    id,
    key: id,
    ruleId: "rule",
    severity: 8,
    title: "Urgent",
  });
}
function missed(id = "call") {
  const call = service.get("owner", id);
  return service.event({
    ownerId: "owner",
    id,
    attempt: call.attempts,
    externalId: call.externalId!,
    eventId: `missed:${call.attempts}`,
    outcome: "missed",
  });
}
test("rule thresholds, bounded CRUD and duplicate event identity", () => {
  const call = create();
  expect(create()).toEqual(call);
  expect(() =>
    service.create({
      ownerId: "owner",
      id: "other",
      key: "call",
      ruleId: "rule",
      severity: 9,
      title: "different",
    }),
  ).toThrow(expect.objectContaining({ code: "KEY_CONFLICT" }));
  expect(
    service.create({
      ownerId: "owner",
      id: "low",
      key: "low",
      ruleId: "rule",
      severity: 1,
      title: "low",
    }).state,
  ).toBe("suppressed");
  expect(() => service.list({ ownerId: "owner", limit: 10000 })).toThrow();
  expect(() => service.get("other", "call")).toThrow();
});
test("attempt claims enforce count/spacing across calls and fallback is delivered once", async () => {
  create();
  const first = await service.dispatch("owner", "call");
  expect(first.state).toBe("ringing");
  await service.dispatch("owner", "call");
  expect(dialed).toHaveLength(1);
  create("other");
  await service.dispatch("owner", "other");
  expect(dialed).toHaveLength(1);
  missed();
  f.clock("2026-12-12T08:00:01Z");
  await service.dispatch("owner", "call");
  expect(dialed).toHaveLength(2);
  missed();
  f.clock("2026-12-12T08:00:02Z");
  const done = await service.dispatch("owner", "call");
  expect(done.state).toBe("completed");
  await service.dispatch("owner", "call");
  expect(fallbacks).toHaveLength(1);
  await service.dispatch("owner", "other");
  expect(dialed).toHaveLength(2);
});
test("concurrent dispatch and pickup claims select one device and stop ringing", async () => {
  create();
  let release!: (v: { externalId: string }) => void;
  ports.dial = () =>
    new Promise((r) => {
      release = r;
    });
  const pending = service.dispatch("owner", "call");
  expect((await service.dispatch("owner", "call")).state).toBe("dispatching");
  const call = service.get("owner", "call");
  await service.pickup({
    ownerId: "owner",
    id: "call",
    expectedRevision: call.revision,
    deviceId: "phone",
  });
  await expect(
    service.pickup({
      ownerId: "owner",
      id: "call",
      expectedRevision: call.revision,
      deviceId: "tablet",
    }),
  ).rejects.toMatchObject({ code: "PICKUP_CLAIMED" });
  release({ externalId: "late-ring" });
  expect((await pending).state).toBe("picked_up");
  expect(stopped).toEqual(["late-ring"]);
});
test("cancellation prevents late dial resurrection; uncertain failure never retries", async () => {
  create();
  let release!: (v: { externalId: string }) => void;
  ports.dial = () =>
    new Promise((r) => {
      release = r;
    });
  const pending = service.dispatch("owner", "call");
  const call = service.get("owner", "call");
  await service.cancel({
    ownerId: "owner",
    id: "call",
    expectedRevision: call.revision,
  });
  release({ externalId: "late" });
  expect((await pending).state).toBe("canceled");
  expect(stopped).toContain("late");
  create("broken");
  f.clock("2026-12-12T08:00:10Z");
  ports.dial = async () => {
    throw new Error("timeout after send");
  };
  expect((await service.dispatch("owner", "broken")).state).toBe("unknown");
  expect((await service.dispatch("owner", "broken")).attempts).toBe(1);
});
test("quiet hours suppress dispatch and fallback partial failure is durable", async () => {
  const rule = service.getRule("owner", "rule");
  service.updateRule({
    ...rule,
    expectedRevision: rule.revision,
    quietStartHour: 7,
    quietEndHour: 10,
  });
  expect(create().state).toBe("suppressed");
  service.updateRule({
    ...service.getRule("owner", "rule"),
    expectedRevision: rule.revision + 1,
    quietStartHour: undefined,
    quietEndHour: undefined,
    maxAttempts: 1,
  });
  create("new");
  await service.dispatch("owner", "new");
  missed("new");
  f.clock("2026-12-12T08:00:01Z");
  ports.fallback = async () => {
    throw new Error("lost");
  };
  const failed = await service.dispatch("owner", "new");
  expect(failed.fallbackState).toBe("unknown");
  await service.dispatch("owner", "new");
  expect(service.get("owner", "new").fallbackState).toBe("unknown");
});

test("daily budgets count actual attempts on each local day, not a call's lifetime total", async () => {
  f.clock("2026-12-12T23:59:59Z");
  create();
  await service.dispatch("owner", "call");
  missed();
  f.clock("2026-12-13T00:00:00Z");
  await service.dispatch("owner", "call");
  f.clock("2026-12-13T00:00:01Z");
  create("other");
  await service.dispatch("owner", "other");
  expect(dialed).toHaveLength(3);
});

test("a second fallback dispatcher cannot steal the first dispatcher's committed claim", async () => {
  create();
  await service.dispatch("owner", "call");
  missed();
  f.clock("2026-12-12T08:00:01Z");
  await service.dispatch("owner", "call");
  missed();
  f.clock("2026-12-12T08:00:02Z");
  let release!: (value: { receiptId: string }) => void;
  ports.fallback = () =>
    new Promise((r) => {
      release = r;
    });
  const pending = service.dispatch("owner", "call");
  await service.dispatch("owner", "call");
  release({ receiptId: "notification" });
  expect((await pending).state).toBe("completed");
});

test("late dial stop failure retains provider identity and error without undoing cancel", async () => {
  create();
  let release!: (value: { externalId: string }) => void;
  ports.dial = () =>
    new Promise((r) => {
      release = r;
    });
  ports.stop = async () => {
    throw new Error("provider stop unavailable");
  };
  const pending = service.dispatch("owner", "call");
  const call = service.get("owner", "call");
  await service.cancel({
    ownerId: "owner",
    id: call.id,
    expectedRevision: call.revision,
  });
  release({ externalId: "late-provider" });
  expect(await pending).toMatchObject({
    state: "canceled",
    externalId: "late-provider",
    error: expect.stringContaining("stop unavailable"),
  });
  const current = service.get("owner", "call");
  await service.cancel({
    ownerId: "owner",
    id: call.id,
    expectedRevision: current.revision,
  });
  expect(service.get("owner", "call").state).toBe("canceled");
});

test("verified provider results recover a call but never revive a canceled call", async () => {
  create();
  ports.dial = async () => {
    throw new Error("response lost");
  };
  const unknown = await service.dispatch("owner", "call");
  f.db.write((sql) =>
    sql.run(
      "UPDATE personal_media_receipts SET payload=? WHERE kind='call.dial'",
      JSON.stringify({ status: "done", result: { externalId: "verified" } }),
    ),
  );
  const ringing = await service.reconcile({
    ownerId: "owner",
    id: "call",
    expectedRevision: unknown.revision,
  });
  expect(ringing).toMatchObject({ state: "ringing", externalId: "verified" });
  const canceled = await service.cancel({
    ownerId: "owner",
    id: "call",
    expectedRevision: ringing.revision,
  });
  expect(
    (
      await service.reconcile({
        ownerId: "owner",
        id: "call",
        expectedRevision: canceled.revision,
      })
    ).state,
  ).toBe("canceled");
});
