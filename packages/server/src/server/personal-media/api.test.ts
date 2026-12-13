import { afterEach, beforeEach, expect, test } from "vitest";
import { z } from "zod";
import { fixture } from "./test-fixture.js";
import { PersonalMediaApi } from "./api.js";
import { ReviewService } from "./reviews.js";
import { UrgentCallService } from "./urgent-calls.js";
import { SubscriptionService } from "./subscriptions.js";

let f: Awaited<ReturnType<typeof fixture>>;
let api: PersonalMediaApi;
let allowed: boolean;
const context = { ownerId: "owner" };
beforeEach(async () => {
  f = await fixture();
  allowed = true;
  api = new PersonalMediaApi({
    recordings: f.recordings,
    reviews: new ReviewService(f.store, {
      summarize: async () => ({
        summary: "review",
        actions: [],
        citations: [],
      }),
      confirmAction: async () => ({ receiptId: "task" }),
      schedule: async () => ({ receiptId: "event" }),
      cancelSchedule: async () => {},
      voice: async () => ({ receiptId: "voice" }),
    }),
    calls: new UrgentCallService(f.store, {
      dial: async () => ({ externalId: "call" }),
      stop: async () => {},
      fallback: async () => ({ receiptId: "fallback" }),
    }),
    subscriptions: new SubscriptionService(f.store, {
      catalog: () => [{ name: "read", readonly: true, input: z.object({}) }],
      runTool: async () => ({ items: [] }),
      deliver: async () => ({ receiptId: "delivery" }),
    }),
    authorize: async () => allowed,
  });
});
afterEach(async () => {
  await f.close();
});

test("parent API binds trusted owner, rejects unknown methods and enforces permission/bounds", async () => {
  const input = {
    id: "r",
    title: "Meeting",
    kind: "meeting",
    startedAt: "2026-12-12T00:00:00Z",
  };
  await expect(
    api.dispatch(context, "personal_media.recordings.create", {
      ...input,
      ownerId: "stranger",
    }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  allowed = false;
  await expect(
    api.dispatch(context, "personal_media.recordings.create", input),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  allowed = true;
  await expect(api.dispatch(context, "personal_media.nope", {})).rejects.toMatchObject({
    code: "UNKNOWN_METHOD",
  });
  const r = await api.request(context, "personal_media.recordings.create", {
    ...input,
    kind: "meeting",
  });
  expect(r.ownerId).toBe("owner");
  await expect(
    api.dispatch(context, "personal_media.recordings.list", { limit: 101 }),
  ).rejects.toThrow();
  await expect(
    api.dispatch({ ownerId: "stranger" }, "personal_media.recordings.get", {
      id: "r",
    }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
});

test("API media transport ACKs real files, reads bounded bytes and syncs a tombstone", async () => {
  await api.dispatch(context, "personal_media.recordings.create", {
    id: "r",
    title: "Meeting",
    kind: "meeting",
    startedAt: "2026-12-12T00:00:00Z",
  });
  const bytes = Buffer.from("real API media");
  const upload = {
    id: "r",
    expectedRevision: 1,
    segment: {
      sequence: 0,
      startMs: 0,
      endMs: 1000,
      mime: "audio/pcm" as const,
    },
    bytesBase64: bytes.toString("base64"),
  };
  const ack = await api.request(context, "personal_media.recordings.append", upload);
  expect(await api.request(context, "personal_media.recordings.append", upload)).toEqual(ack);
  const read = await api.request(context, "personal_media.recordings.read", {
    id: "r",
    sequence: 0,
    offset: 0,
    length: 5,
  });
  expect(Buffer.from(read.bytesBase64, "base64")).toEqual(bytes.subarray(0, 5));
  await expect(
    api.dispatch(context, "personal_media.recordings.append", {
      ...upload,
      bytesBase64: "%%%",
    }),
  ).rejects.toThrow();
  await api.request(context, "personal_media.recordings.delete", {
    id: "r",
    expectedRevision: ack.revision,
  });
  const sync = await api.request(context, "personal_media.sync", { after: 0 });
  expect(sync.changes.at(-1)).toMatchObject({ deleted: true });
});

test("API exposes rule/call/subscription/review/schedule CRUD and unknown-effect health", async () => {
  const rule = await api.request(context, "personal_media.rules.create", {
    id: "rule",
    enabled: true,
    timezone: "UTC",
    minSeverity: 5,
    maxAttempts: 1,
    dailyLimit: 1,
    spacingMs: 1000,
  });
  expect(await api.request(context, "personal_media.rules.list", {})).toHaveLength(1);
  const call = await api.request(context, "personal_media.calls.create", {
    id: "call",
    key: "incident",
    ruleId: rule.id,
    severity: 8,
    title: "Incident",
  });
  const ringing = await api.request(context, "personal_media.calls.dispatch", {
    id: call.id,
  });
  expect(ringing.state).toBe("ringing");
  await api.request(context, "personal_media.calls.cancel", {
    id: call.id,
    expectedRevision: ringing.revision,
  });
  const sub = await api.request(context, "personal_media.subscriptions.create", {
    id: "sub",
    sourceId: "feed",
    mode: "push",
    enabled: true,
  });
  await api.request(context, "personal_media.subscriptions.push", {
    id: sub.id,
    key: "push-1",
    items: [
      {
        id: "v",
        title: "Video",
        body: "",
        time: "2026-12-12T00:00:00Z",
        attachments: [
          {
            id: "video",
            mime: "video/mp4",
            url: "https://example.test/video.mp4",
          },
        ],
      },
    ],
  });
  expect(
    (
      await api.request(context, "personal_media.subscriptions.items", {
        id: sub.id,
      })
    )[0]?.attachments[0]?.mime,
  ).toBe("video/mp4");
  const review = await api.request(context, "personal_media.reviews.day", {
    date: "2026-12-12",
    timezone: "UTC",
  });
  const schedule = await api.request(context, "personal_media.schedules.create", {
    id: "schedule",
    date: "2026-12-12",
    timezone: "UTC",
    localTime: "09:00",
    durationMinutes: 30,
    reviewId: review.id,
  });
  expect(await api.request(context, "personal_media.schedules.list", {})).toHaveLength(1);
  await api.request(context, "personal_media.schedules.delete", {
    id: schedule.id,
    expectedRevision: schedule.revision,
  });
  f.db.write((sql) => {
    sql.run(
      "INSERT INTO personal_media_receipts VALUES(?,?,?,?,?)",
      "owner",
      "review.voice",
      "abandoned",
      "hash",
      JSON.stringify({ status: "claiming" }),
    );
  });
  expect(await api.request(context, "personal_media.health", {})).toEqual(
    expect.arrayContaining([expect.objectContaining({ key: "abandoned", status: "claiming" })]),
  );
});

test("response byte limits reject oversized pages while smaller pages remain usable", async () => {
  for (let i = 0; i < 75; i++) {
    const review = await api.request(context, "personal_media.reviews.day", {
      date: `2026-12-${String((i % 28) + 1).padStart(2, "0")}`,
      timezone: "UTC",
    });
    f.db.write((sql) => {
      f.store.put(sql, "review", {
        ...review,
        id: `large-${i}`,
        summary: "x".repeat(30000),
      });
    });
  }
  await expect(
    api.dispatch(context, "personal_media.reviews.list", { limit: 100 }),
  ).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
  expect(await api.request(context, "personal_media.reviews.list", { limit: 1 })).toHaveLength(1);
});
