import { afterEach, beforeEach, expect, test } from "vitest";
import { z } from "zod";
import { fixture } from "./test-fixture.js";
import { ReviewService, type ReviewPorts } from "./reviews.js";
import { UrgentCallService, type UrgentCallPorts } from "./urgent-calls.js";
import { SubscriptionService, type SubscriptionPorts } from "./subscriptions.js";
import { PersonalMediaRequests } from "@getpaseo/protocol/personal-media";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import pino from "pino";
import { openDaemonDatabase } from "../database/index.js";
import { personalMediaSchema } from "./schema.js";
import { PersonalMediaStore } from "./store.js";
import { RecordingService } from "./recordings.js";
import { reconcileEffect } from "./effects.js";
import { PersonalMediaApi } from "./api.js";

let f: Awaited<ReturnType<typeof fixture>>;
beforeEach(async () => {
  f = await fixture();
});
afterEach(async () => {
  await f.close();
});
const ownerId = "owner";
const window = { ownerId, date: "2026-12-05", timezone: "UTC" };
async function meeting() {
  f.recordings.create({
    ownerId,
    id: "meeting",
    title: "Planning",
    kind: "meeting",
    startedAt: "2026-12-05T09:00:00Z",
  });
  await f.recordings.append({
    ownerId,
    id: "meeting",
    expectedRevision: 1,
    segment: { sequence: 0, startMs: 0, endMs: 1000, mime: "audio/pcm", text: "Ship Friday" },
    bytes: Buffer.from("real media"),
  });
  f.recordings.control({ ownerId, id: "meeting", expectedRevision: 2, operation: "stop" });
  return f.recordings.finalize({
    ownerId,
    id: "meeting",
    expectedRevision: 3,
    lines: [{ sequence: 0, text: "Ship Friday", speakerId: "alex" }],
    speakers: [{ id: "alex", name: "Alex" }],
  });
}
function reviewPorts(): ReviewPorts {
  return {
    summarize: async (i) => ({
      summary: i.lines.map((l) => l.text).join(" "),
      citations: i.lines.map((l) => ({ recordingId: l.recordingId, sequence: l.sequence })),
      actions: [],
    }),
    confirmAction: async () => ({ receiptId: "todo" }),
    schedule: async () => ({ receiptId: "event" }),
    voice: async () => ({ receiptId: "voice" }),
  };
}
test("minutes retain structured actions without creating Todos implicitly", async () => {
  const r = await meeting();
  const m = f.recordings.saveMinutes({
    ownerId,
    id: r.id,
    expectedRevision: r.revision,
    title: "Plan",
    summary: "Ship",
    actions: [],
    citations: [0],
    structuredActions: [
      {
        id: "ship",
        what: "Ship",
        owner: "Alex",
        deadline: "Friday",
        dueDate: "2026-12-11",
        citations: [{ sequence: 0, atMs: 0 }],
      },
    ],
    points: [{ text: "Plan", who: "Alex", citations: [{ sequence: 0 }] }],
    decisions: [],
    openQuestions: [],
  });
  expect(m.structuredActions?.[0]).toMatchObject({
    owner: "Alex",
    deadline: "Friday",
    dueDate: "2026-12-11",
  });
  expect(f.recordings.listMinutes(ownerId, r.id)[0]).toEqual(m);
  expect(f.store.effectHealth({ ownerId })).toEqual([]);
});
test("material mutations are revisioned, cited authoritatively and late minutes cannot publish", async () => {
  const r = await meeting();
  expect(PersonalMediaRequests).toHaveProperty("personal_media.recordings.materials");
  const material = {
    id: "deck",
    kind: "document" as const,
    title: "Roadmap",
    url: "https://example.com/deck",
    sharer: "Alex",
    atMs: 0,
    text: "Version one",
  };
  const withMaterial = f.recordings.setMaterials({
    ownerId,
    id: r.id,
    expectedRevision: r.revision,
    materials: [material],
  });
  const saved = f.recordings.saveMinutes({
    ownerId,
    id: r.id,
    expectedRevision: withMaterial.revision,
    title: "Plan",
    summary: "Ship",
    actions: [],
    citations: [],
    references: [material],
    structuredActions: [{ id: "ship", what: "Ship", citations: [{ materialId: "deck" }] }],
  });
  expect(saved.references?.[0].title).toBe("Roadmap");
  let release!: () => void;
  const pending = f.recordings.generateMinutes(ownerId, r.id, {
    generate: async ({ recording }) => {
      expect(recording.materials?.[0].text).toBe("Version one");
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return { title: "Old", summary: "Old", actions: [], citations: [], references: [material] };
    },
  });
  const current = f.recordings.get(ownerId, r.id);
  f.recordings.setMaterials({
    ownerId,
    id: r.id,
    expectedRevision: current.revision,
    materials: [{ ...material, text: "Corrected" }],
  });
  release();
  await expect(pending).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
  const latest = f.recordings.get(ownerId, r.id);
  expect(() =>
    f.recordings.saveMinutes({
      ownerId,
      id: r.id,
      expectedRevision: latest.revision,
      title: "Bad",
      summary: "",
      citations: [],
      actions: [],
      references: [{ ...material, title: "Fabricated" }],
    }),
  ).toThrow(expect.objectContaining({ code: "BAD_MATERIAL_REFERENCE" }));
});
test("weekly pages calculate Todo completion, stuck and project effort and Assistant rhythm without a model", async () => {
  const ports = reviewPorts();
  ports.todos = async () => [
    {
      id: "done",
      title: "Done",
      state: "done",
      project: "P",
      createdAt: "2026-12-05T01:00:00Z",
      updatedAt: "2026-12-06T01:00:00Z",
      closedAt: "2026-12-06T01:00:00Z",
    },
    {
      id: "stuck",
      title: "Waiting",
      state: "open",
      project: "P",
      createdAt: "2026-11-01T01:00:00Z",
      updatedAt: "2026-12-01T01:00:00Z",
    },
  ];
  ports.assistantMessages = async () => [
    { id: "a", at: "2026-12-05T09:00:00Z" },
    { id: "b", at: "2026-12-05T10:00:00Z" },
    { id: "out", at: "2026-12-12T00:00:00Z" },
  ];
  ports.summarize = async () => {
    throw new Error("No model");
  };
  const review = await new ReviewService(f.store, ports).week({
    ...window,
    sourceIds: ["todos", "assistant"],
  });
  expect(review.pages?.find((p) => p.kind === "summary")?.measures).toMatchObject({
    completed: 1,
    created: 1,
    messages: 2,
  });
  expect(review.pages?.find((p) => p.kind === "stuck")?.items?.[0].id).toBe("stuck");
  expect(review.pages?.find((p) => p.kind === "effort")?.bars).toEqual([
    { project: "P", count: 1 },
  ]);
  expect(review.pages?.find((p) => p.kind === "rhythm")?.days?.[0].hours[9]).toBe(1);
});
test("project effort counts created, closed and open-changed Todos once, not only completions", async () => {
  const ports = reviewPorts();
  ports.todos = async () => [
    {
      id: "new",
      title: "New",
      state: "open",
      project: "P",
      createdAt: "2026-12-05T00:00:00Z",
      updatedAt: "2026-12-06T00:00:00Z",
    },
    {
      id: "changed",
      title: "Changed",
      state: "open",
      project: "P",
      createdAt: "2026-11-01T00:00:00Z",
      updatedAt: "2026-12-06T00:00:00Z",
    },
    {
      id: "done",
      title: "Done",
      state: "done",
      project: "Q",
      createdAt: "2026-11-01T00:00:00Z",
      updatedAt: "2026-12-06T00:00:00Z",
      closedAt: "2026-12-06T00:00:00Z",
    },
  ];
  const review = await new ReviewService(f.store, ports).week({ ...window, sourceIds: ["todos"] });
  expect(review.pages?.find((p) => p.kind === "effort")?.bars).toEqual([
    { project: "P", count: 2 },
    { project: "Q", count: 1 },
  ]);
});
test("weekly factual pages survive a missing narrative model without caching failed summaries", async () => {
  await meeting();
  const ports = reviewPorts();
  ports.todos = async () => [];
  ports.summarize = async () => {
    throw new Error("Model unavailable");
  };
  const service = new ReviewService(f.store, ports);
  const review = await service.week({ ...window, sourceIds: ["recordings", "todos"] });
  expect(review.pages?.find((p) => p.kind === "summary")?.measures?.completed).toBe(0);
  expect(review.sources).toContainEqual({
    id: "digests",
    status: "failed",
    detail: "Model unavailable",
  });
  expect(review.digests).toEqual([]);
  expect(f.db.read((sql) => sql.all("SELECT * FROM personal_media_blocks"))).toEqual([]);
});
test("weekly multi-source digests and narrative reuse survive service recreation and corrections invalidate only changed days", async () => {
  const ports = reviewPorts();
  let summaries = 0;
  let text = "Original";
  ports.summarize = async (i) => {
    summaries++;
    return { summary: i.lines.map((l) => l.text).join(" "), citations: [], actions: [] };
  };
  ports.weekSources = [
    {
      id: "chats",
      collect: async () => [
        {
          recordingId: "thread",
          sequence: 0,
          text,
          from: "2026-12-05T09:00:00Z",
          to: "2026-12-05T09:00:01Z",
        },
      ],
    },
  ];
  const service = new ReviewService(f.store, ports);
  const first = await service.week({ ...window, sourceIds: ["chats"] });
  expect(first.digests?.[0].date).toBe("2026-12-05");
  const count = summaries;
  await new ReviewService(f.store, ports).week({ ...window, sourceIds: ["chats"] });
  expect(summaries).toBe(count);
  text = "Corrected";
  const corrected = await service.week({ ...window, sourceIds: ["chats"] });
  expect(corrected.summary).toContain("Corrected");
  expect(summaries).toBe(count + 2);
  await service.delete({ ownerId, id: corrected.id, expectedRevision: corrected.revision });
  await expect(service.week({ ...window, sourceIds: ["chats"] })).rejects.toMatchObject({
    code: "DELETED",
  });
});
function calls(ports?: Partial<UrgentCallPorts>) {
  const service = new UrgentCallService(f.store, {
    dial: async () => ({ externalId: "phone" }),
    stop: async () => {},
    fallback: async () => ({ receiptId: "push" }),
    ...ports,
  });
  service.createRule({
    ownerId,
    id: "rule",
    enabled: true,
    timezone: "UTC",
    minSeverity: 1,
    maxAttempts: 2,
    dailyLimit: 5,
    spacingMs: 1000,
    ringTimeoutMs: 10000,
  });
  service.create({
    ownerId,
    id: "call",
    key: "call",
    ruleId: "rule",
    severity: 8,
    title: "Urgent",
  });
  return service;
}
test("known-unavailable telephony falls back once; ambiguous dial failure does not resend", async () => {
  let pushes = 0;
  const service = calls({
    availability: async () => "unavailable",
    dial: async () => {
      throw new Error("Must not dial");
    },
    fallback: async () => {
      pushes++;
      return { receiptId: "push" };
    },
  });
  expect((await service.dispatch(ownerId, "call")).state).toBe("completed");
  await service.dispatch(ownerId, "call");
  expect(pushes).toBe(1);
});
test("call event outcomes bind attempt/provider, reject replay conflicts and late reports never resurrect cancellation", async () => {
  const service = calls();
  const ringing = await service.dispatch(ownerId, "call");
  expect(PersonalMediaRequests).toHaveProperty("personal_media.calls.event");
  const event = {
    ownerId,
    id: "call",
    eventId: "event",
    attempt: 1,
    externalId: "phone",
    outcome: "missed" as const,
  };
  const missed = service.event(event);
  expect(missed.lastOutcome).toBe("missed");
  expect(service.event(event)).toEqual(missed);
  expect(() => service.event({ ...event, outcome: "declined" })).toThrow(
    expect.objectContaining({ code: "KEY_CONFLICT" }),
  );
  expect(() => service.event({ ...event, eventId: "wrong", externalId: "other" })).toThrow(
    expect.objectContaining({ code: "CALL_EVENT_MISMATCH" }),
  );
  const canceled = await service.cancel({ ownerId, id: "call", expectedRevision: missed.revision });
  expect(service.event({ ...event, eventId: "late", outcome: "declined" }).state).toBe(
    canceled.state,
  );
  expect(ringing.attempts).toBe(1);
});
test("ring timeout is independent of retry spacing and decline schedules fallback without another dial", async () => {
  let dialed = 0;
  let pushed = 0;
  const service = calls({
    dial: async () => {
      dialed++;
      return { externalId: `phone-${dialed}` };
    },
    fallback: async () => {
      pushed++;
      return { receiptId: "push" };
    },
  });
  await service.dispatch(ownerId, "call");
  f.clock("2026-12-12T08:00:01Z");
  await service.dispatch(ownerId, "call");
  expect(dialed).toBe(1);
  f.clock("2026-12-12T08:00:10Z");
  const timed = await service.dispatch(ownerId, "call");
  expect(timed.lastOutcome).toBe("ring_timeout");
  f.clock("2026-12-12T08:00:11Z");
  const again = await service.dispatch(ownerId, "call");
  expect(again.attempts).toBe(2);
  service.event({
    ownerId,
    id: "call",
    eventId: "decline",
    attempt: 2,
    externalId: "phone-2",
    outcome: "declined",
  });
  await service.dispatch(ownerId, "call");
  expect(dialed).toBe(2);
  expect(pushed).toBe(1);
});
function subscriptions(deliver?: SubscriptionPorts["deliver"]) {
  return new SubscriptionService(f.store, {
    catalog: () => [{ name: "read", readonly: true, input: z.object({}) }],
    runTool: async () => ({ items: [] }),
    deliver: deliver ?? (async () => ({ receiptId: "delivered" })),
  });
}
const item = {
  id: "message",
  title: "Original",
  body: "Body",
  time: "2026-12-12T08:00:00Z",
  attachments: [],
  sourceId: "original-source",
  threadId: "thread",
  sourceItemId: "original-message",
  read: false,
  settled: false,
};
test("things recipes preserve identity and read/settlement state with independent Inbox and KB receipts", async () => {
  const sent: string[] = [];
  const service = subscriptions(async (i) => {
    sent.push(i.destination ?? "legacy");
    if (i.destination === "inbox") throw new Error("Ambiguous Inbox result");
    return { receiptId: "kb" };
  });
  service.create({
    ownerId,
    id: "sub",
    sourceId: "feed",
    mode: "poll",
    recipe: {
      mode: "things",
      tool: "read",
      args: {},
      itemsPath: "$.items",
      fields: {
        id: "$.id",
        title: "$.title",
        body: "$.body",
        time: "$.time",
        sourceId: "$.sourceId",
        sourceItemId: "$.sourceItemId",
        threadId: "$.threadId",
        read: "$.read",
        settled: "$.settled",
      },
      groupBy: "thread",
    },
    enabled: true,
    intervalMs: 1000,
    destinations: { inbox: true, kb: true },
  });
  service.ports.runTool = async () => ({ items: [item] });
  await service.poll(ownerId, "sub");
  expect(service.items(ownerId, "sub")[0]).toMatchObject(item);
  await service.deliver(ownerId, "sub");
  await service.deliver(ownerId, "sub");
  expect(sent).toEqual(["inbox", "kb"]);
  const health = service.destinationHealth(ownerId, "sub");
  expect(health).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ destination: "inbox", status: "unknown" }),
      expect.objectContaining({ destination: "kb", status: "done" }),
    ]),
  );
});
test("thread/source grouping and item read/settlement edits do not mutate delivery or other members", () => {
  const service = subscriptions();
  service.create({
    ownerId,
    id: "sub",
    sourceId: "feed",
    mode: "push",
    enabled: true,
    destinations: { inbox: true, kb: false },
    groupBy: "thread",
  });
  service.push({
    ownerId,
    id: "sub",
    key: "push",
    items: [item, { ...item, id: "second", sourceItemId: "second" }],
  });
  expect(PersonalMediaRequests).toHaveProperty("personal_media.subscriptions.item_state");
  const signature = service.deliveryHealth(ownerId, "sub").find((i) => i.id === item.id)!.signature;
  service.setItemState({
    ownerId,
    id: "sub",
    itemId: item.id,
    signature,
    read: true,
    settled: true,
  });
  expect(service.groups(ownerId, "sub")[0].items).toHaveLength(2);
  expect(service.items(ownerId, "sub").find((i) => i.id === "second")?.read).toBe(false);
  expect(service.destinationHealth(ownerId, "sub").every((i) => i.status === "pending")).toBe(true);
  expect(() =>
    service.setItemState({
      ownerId,
      id: "sub",
      itemId: item.id,
      signature: "0".repeat(64),
      read: false,
    }),
  ).toThrow(expect.objectContaining({ code: "REVISION_CONFLICT" }));
});
test("weekly deletion redacts typed pages and digests including historical sync", async () => {
  const r = await meeting();
  const ports = reviewPorts();
  ports.todos = async () => [
    {
      id: "t",
      title: "Private Todo",
      state: "open",
      createdAt: "2026-11-01T00:00:00Z",
      updatedAt: "2026-11-02T00:00:00Z",
    },
  ];
  const service = new ReviewService(f.store, ports);
  const review = await service.week({ ...window, sourceIds: ["recordings", "todos"] });
  await f.recordings.delete({ ownerId, id: r.id, expectedRevision: r.revision });
  const stale = service.get(ownerId, review.id);
  expect(stale.pages).toEqual([]);
  expect(stale.digests).toEqual([]);
  expect(JSON.stringify(f.store.sync({ ownerId, after: 0 }))).not.toContain("Private Todo");
  const newer = await service.week({ ...window, sourceIds: ["recordings", "todos"] });
  const deleted = service.delete({ ownerId, id: newer.id, expectedRevision: newer.revision });
  expect(deleted.pages).toEqual([]);
  expect(deleted.digests).toEqual([]);
});
test("corrections during a weekly model call cannot populate durable cache", async () => {
  let text = "Old",
    release!: () => void;
  const ports = reviewPorts();
  ports.weekSources = [
    {
      id: "chat",
      collect: async () => [
        {
          recordingId: "chat",
          sequence: 0,
          text,
          from: "2026-12-05T01:00:00Z",
          to: "2026-12-05T01:00:01Z",
        },
      ],
    },
  ];
  ports.summarize = async (i) => {
    if (i.kind === "day")
      await new Promise<void>((r) => {
        release = r;
      });
    return { summary: i.lines.map((l) => l.text).join(" "), citations: [], actions: [] };
  };
  const pending = new ReviewService(f.store, ports).week({ ...window, sourceIds: ["chat"] });
  await new Promise((r) => setImmediate(r));
  text = "Corrected";
  release();
  await expect(pending).rejects.toMatchObject({ code: "SOURCE_CHANGED" });
  expect(f.db.read((sql) => sql.all("SELECT * FROM personal_media_blocks"))).toEqual([]);
});
test("two daily digests reuse unchanged days and preserve manually edited weekly text", async () => {
  let text = "First",
    count = 0;
  const ports = reviewPorts();
  ports.weekSources = [
    {
      id: "chat",
      collect: async () => [
        {
          recordingId: "one",
          sequence: 0,
          text,
          from: "2026-12-05T01:00:00Z",
          to: "2026-12-05T01:00:01Z",
        },
        {
          recordingId: "two",
          sequence: 0,
          text: "Second",
          from: "2026-12-06T01:00:00Z",
          to: "2026-12-06T01:00:01Z",
        },
      ],
    },
  ];
  ports.summarize = async (i) => {
    count++;
    return { summary: i.lines.map((l) => l.text).join(" "), citations: [], actions: [] };
  };
  const service = new ReviewService(f.store, ports);
  const a = await service.week({ ...window, sourceIds: ["chat"] });
  expect(count).toBe(3);
  service.update({ ownerId, id: a.id, expectedRevision: a.revision, summary: "Edited" });
  expect((await service.week({ ...window, sourceIds: ["chat"] })).summary).toBe("Edited");
  expect(count).toBe(3);
  text = "New first";
  const b = await service.week({ ...window, sourceIds: ["chat"] });
  expect(count).toBe(5);
  expect(b.digests?.[1]).toEqual(a.digests?.[1]);
});
test("known provider outcome reconciliation adopts destination receipt without resend", async () => {
  let sent = 0;
  const service = subscriptions(async () => {
    sent++;
    throw new Error("Lost response");
  });
  service.create({
    ownerId,
    id: "sub",
    sourceId: "feed",
    mode: "push",
    enabled: true,
    destinations: { inbox: true, kb: false },
  });
  service.push({ ownerId, id: "sub", key: "push", items: [item] });
  await service.deliver(ownerId, "sub");
  const receipt = f.store
    .effectHealth({ ownerId })
    .find((r) => r.kind === "subscription.destination")!;
  await reconcileEffect(
    f.store,
    { ownerId, kind: receipt.kind, key: receipt.key },
    { probe: async () => ({ status: "done", result: { receiptId: "verified" } }) },
  );
  expect(service.reconcileDeliveries(ownerId, "sub")).toBe(1);
  await service.deliver(ownerId, "sub");
  expect(sent).toBe(1);
  expect(service.destinationHealth(ownerId, "sub")[0]).toMatchObject({
    status: "done",
    receiptId: "verified",
  });
});
test("subscription corrections retain identity and local read/settlement state", async () => {
  const service = subscriptions();
  service.create({
    ownerId,
    id: "sub",
    sourceId: "feed",
    mode: "push",
    enabled: true,
    destinations: { inbox: false, kb: true },
    groupBy: "source",
  });
  service.push({ ownerId, id: "sub", key: "one", items: [item] });
  service.setItemState({
    ownerId,
    id: "sub",
    itemId: item.id,
    signature: service.deliveryHealth(ownerId, "sub")[0]!.signature,
    read: true,
    settled: true,
  });
  service.push({ ownerId, id: "sub", key: "two", items: [{ ...item, body: "Corrected" }] });
  expect(service.items(ownerId, "sub")[0]).toMatchObject({
    sourceId: item.sourceId,
    read: true,
    settled: true,
    body: "Corrected",
  });
  expect(() =>
    service.push({ ownerId, id: "sub", key: "wrong", items: [{ ...item, sourceId: "other" }] }),
  ).toThrow(expect.objectContaining({ code: "ITEM_IDENTITY_CONFLICT" }));
  expect(service.groups(ownerId, "sub")[0].items[0].sourceItemId).toBe(item.sourceItemId);
});
test("read-state edits during delivery do not cancel it; destination grouping retains the original source", async () => {
  let release!: () => void;
  const received: Parameters<SubscriptionPorts["deliver"]>[0][] = [];
  const service = subscriptions(async (i) => {
    received.push(i);
    await new Promise<void>((r) => {
      release = r;
    });
    return { receiptId: "receipt" };
  });
  service.create({
    ownerId,
    id: "sub",
    sourceId: "feed",
    mode: "push",
    enabled: true,
    groupBy: "thread",
    destinations: { inbox: true, kb: false },
  });
  service.push({ ownerId, id: "sub", key: "push", items: [item] });
  const signature = service.deliveryHealth(ownerId, "sub")[0]!.signature;
  const pending = service.deliver(ownerId, "sub");
  service.setItemState({ ownerId, id: "sub", itemId: item.id, signature, read: true });
  release();
  expect(await pending).toEqual([{ id: item.id, status: "done" }]);
  expect(received[0]).toMatchObject({
    sourceId: item.sourceId,
    subscriptionId: "sub",
    groupBy: "thread",
    groupKey: service.groups(ownerId, "sub")[0].key,
  });
});
test("deleting a subscription during destination delivery never starts the second destination or resurrects data", async () => {
  let release!: () => void;
  let sends = 0;
  const service = subscriptions(async () => {
    sends++;
    await new Promise<void>((r) => {
      release = r;
    });
    return { receiptId: "late" };
  });
  const sub = service.create({
    ownerId,
    id: "sub",
    sourceId: "feed",
    mode: "push",
    enabled: true,
    destinations: { inbox: true, kb: true },
  });
  service.push({ ownerId, id: "sub", key: "push", items: [item] });
  const pending = service.deliver(ownerId, "sub");
  service.delete({ ownerId, id: "sub", expectedRevision: sub.revision + 1 });
  release();
  await expect(pending).rejects.toMatchObject({ code: "DELETED" });
  expect(sends).toBe(1);
  expect(f.db.read((sql) => sql.all("SELECT * FROM personal_media_destinations"))).toEqual([]);
  expect(f.db.read((sql) => sql.all("SELECT * FROM personal_media_items"))).toEqual([]);
});
test("late completed dial binds attempt but cannot resurrect a canceled call", async () => {
  let release!: (value: { externalId: string }) => void;
  const service = calls({
    dial: () =>
      new Promise((r) => {
        release = r;
      }),
  });
  const pending = service.dispatch(ownerId, "call");
  await service.cancel({
    ownerId,
    id: "call",
    expectedRevision: service.get(ownerId, "call").revision,
  });
  release({ externalId: "late" });
  expect((await pending).state).toBe("canceled");
  expect(
    service.event({
      ownerId,
      id: "call",
      eventId: "late",
      attempt: 1,
      externalId: "late",
      outcome: "missed",
    }).state,
  ).toBe("canceled");
});
test("append migration upgrades existing SQLite data and new state survives reopen with real media", async () => {
  const path = join(f.dir, "upgrade.sqlite"),
    logger = pino({ level: "silent" });
  const old = openDaemonDatabase({
    path,
    logger,
    modules: [{ ...personalMediaSchema, migrations: personalMediaSchema.migrations.slice(0, 2) }],
  });
  const oldStore = new PersonalMediaStore(old, f.store.now);
  const recordings = new RecordingService(oldStore, join(f.dir, "upgrade-media"));
  recordings.create({
    ownerId,
    id: "legacy",
    kind: "meeting",
    title: "Legacy",
    startedAt: f.store.now(),
  });
  const ack = await recordings.append({
    ownerId,
    id: "legacy",
    expectedRevision: 1,
    segment: { sequence: 0, startMs: 0, endMs: 1000, mime: "audio/pcm", text: "Legacy words" },
    bytes: Buffer.from("persisted real bytes"),
  });
  old.close();
  let db = openDaemonDatabase({ path, logger, modules: [personalMediaSchema] });
  const store = new PersonalMediaStore(db, f.store.now);
  const upgraded = new RecordingService(store, join(f.dir, "upgrade-media"));
  expect(upgraded.get(ownerId, "legacy").revision).toBe(2);
  upgraded.setMaterials({
    ownerId,
    id: "legacy",
    expectedRevision: 2,
    materials: [{ id: "m", kind: "file", title: "Material" }],
  });
  const sub = new SubscriptionService(store, subscriptions().ports);
  sub.create({
    ownerId,
    id: "sub",
    sourceId: "feed",
    mode: "push",
    enabled: true,
    destinations: { inbox: true, kb: true },
  });
  sub.push({ ownerId, id: "sub", key: "push", items: [item] });
  await sub.deliver(ownerId, "sub");
  const service = new UrgentCallService(store, calls().ports);
  service.createRule({
    ownerId,
    id: "rule",
    enabled: true,
    timezone: "UTC",
    minSeverity: 1,
    maxAttempts: 2,
    dailyLimit: 5,
    spacingMs: 1000,
    ringTimeoutMs: 10000,
  });
  service.create({
    ownerId,
    id: "call",
    key: "call",
    ruleId: "rule",
    severity: 8,
    title: "Urgent",
  });
  await service.dispatch(ownerId, "call");
  const event = {
    ownerId,
    id: "call",
    eventId: "missed",
    attempt: 1,
    externalId: "phone",
    outcome: "missed" as const,
  };
  service.event(event);
  let summaries = 0;
  const reviewAdapter = reviewPorts();
  reviewAdapter.summarize = async (i) => {
    summaries++;
    return { summary: i.lines.map((l) => l.text).join(" "), citations: [], actions: [] };
  };
  const reviewInput = { ownerId, date: "2026-12-12", timezone: "UTC", sourceIds: ["recordings"] };
  const review = await new ReviewService(store, reviewAdapter).week(reviewInput);
  expect(summaries).toBe(2);
  db.close();
  db = openDaemonDatabase({ path, logger, modules: [personalMediaSchema] });
  try {
    const reopened = new PersonalMediaStore(db, f.store.now);
    expect(new UrgentCallService(reopened, service.ports).event(event).lastOutcome).toBe("missed");
    expect(
      new SubscriptionService(reopened, sub.ports)
        .destinationHealth(ownerId, "sub")
        .every((d) => d.status === "done"),
    ).toBe(true);
    expect(
      new RecordingService(reopened, upgraded.mediaRoot).get(ownerId, "legacy").materials?.[0].id,
    ).toBe("m");
    expect(await new ReviewService(reopened, reviewAdapter).week(reviewInput)).toEqual(review);
    expect(summaries).toBe(2);
    expect((await readFile(upgraded.mediaPath(ownerId, "legacy", ack.sha256))).toString()).toBe(
      "persisted real bytes",
    );
  } finally {
    db.close();
  }
});
test("typed APIs expose materials, weekly pages, event outcomes and destination states with authorization", async () => {
  let allowed = true;
  const ports = reviewPorts();
  ports.todos = async () => [];
  const api = new PersonalMediaApi({
    recordings: f.recordings,
    reviews: new ReviewService(f.store, ports),
    calls: calls(),
    subscriptions: subscriptions(),
    authorize: () => allowed,
  });
  const r = await meeting();
  expect(
    (
      await api.request({ ownerId }, "personal_media.recordings.materials", {
        id: r.id,
        expectedRevision: r.revision,
        materials: [{ id: "m", title: "Deck", kind: "document" }],
      })
    ).materials,
  ).toHaveLength(1);
  expect(
    (
      await api.request({ ownerId }, "personal_media.reviews.week", {
        date: window.date,
        timezone: "UTC",
        sourceIds: ["todos"],
      })
    ).pages,
  ).toHaveLength(4);
  await api.request({ ownerId }, "personal_media.calls.dispatch", { id: "call" });
  expect(
    (
      await api.request({ ownerId }, "personal_media.calls.event", {
        id: "call",
        eventId: "e",
        attempt: 1,
        externalId: "phone",
        outcome: "declined",
      })
    ).lastOutcome,
  ).toBe("declined");
  await api.request({ ownerId }, "personal_media.subscriptions.create", {
    id: "sub",
    sourceId: "feed",
    mode: "push",
    enabled: true,
    destinations: { inbox: true, kb: true },
  });
  await api.request({ ownerId }, "personal_media.subscriptions.push", {
    id: "sub",
    key: "push",
    items: [item],
  });
  const signature = (
    await api.request({ ownerId }, "personal_media.subscriptions.delivery_health", { id: "sub" })
  )[0]!.signature;
  expect(
    (
      await api.request({ ownerId }, "personal_media.subscriptions.item_state", {
        id: "sub",
        itemId: item.id,
        signature,
        read: true,
      })
    ).read,
  ).toBe(true);
  expect(
    await api.request({ ownerId }, "personal_media.subscriptions.destination_health", {
      id: "sub",
    }),
  ).toHaveLength(2);
  expect(
    await api.request({ ownerId }, "personal_media.subscriptions.groups", { id: "sub" }),
  ).toHaveLength(1);
  allowed = false;
  await expect(
    api.request({ ownerId }, "personal_media.calls.event", {
      id: "call",
      eventId: "forbidden",
      attempt: 1,
      externalId: "phone",
      outcome: "missed",
    }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});
