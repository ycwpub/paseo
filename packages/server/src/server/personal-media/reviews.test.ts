import { afterEach, beforeEach, expect, test } from "vitest";
import { fixture } from "./test-fixture.js";
import { ReviewService, type ReviewPorts } from "./reviews.js";
import { dayWindow, localInstant } from "./time.js";

let f: Awaited<ReturnType<typeof fixture>>;
let service: ReviewService;
let calls: string[];
let ports: ReviewPorts;
const day = { ownerId: "owner", date: "2026-12-12", timezone: "UTC" };
beforeEach(async () => {
  f = await fixture();
  calls = [];
  ports = {
    summarize: async (input) => {
      calls.push(input.key);
      return {
        summary: input.lines.map((l) => l.text).join(" "),
        citations: input.lines.map((l) => ({
          recordingId: l.recordingId,
          sequence: l.sequence,
        })),
        actions: ["Follow up"],
      };
    },
    confirmAction: async () => ({ receiptId: "task-1" }),
    schedule: async () => ({ receiptId: "schedule-1" }),
    voice: async () => ({ receiptId: "voice-1" }),
  };
  service = new ReviewService(f.store, ports);
});
afterEach(async () => {
  await f.close();
});
async function record(
  id = "meeting",
  startedAt = "2026-12-12T01:00:00Z",
  sequence = 0,
  revision = 1,
) {
  if (revision === 1)
    f.recordings.create({
      ownerId: "owner",
      id,
      title: "Meeting",
      kind: "day",
      startedAt,
    });
  await f.recordings.append({
    ownerId: "owner",
    id,
    expectedRevision: revision,
    segment: {
      sequence,
      startMs: sequence * 3600000,
      endMs: sequence * 3600000 + 1000,
      mime: "audio/pcm",
      text: `words ${sequence}`,
    },
    bytes: Buffer.from(`audio ${sequence}`),
  });
}
test("day caches only unchanged blocks, exposes gaps and confirms actions once", async () => {
  await record();
  const review = await service.day(day);
  expect(review.gaps.length).toBeGreaterThan(0);
  expect(calls).toHaveLength(1);
  await service.day(day);
  expect(calls).toHaveLength(1);
  await record("meeting", undefined, 1, 2);
  const changed = await service.day(day);
  expect(calls).toHaveLength(2);
  expect(changed.blocks).toHaveLength(2);
  const action = changed.actions[0]!;
  const first = await service.confirmAction({
    ownerId: "owner",
    id: changed.id,
    expectedRevision: changed.revision,
    actionId: action.id,
  });
  expect(first.actions[0]).toMatchObject({
    status: "confirmed",
    receiptId: "task-1",
  });
  expect(
    await service.confirmAction({
      ownerId: "owner",
      id: first.id,
      expectedRevision: changed.revision,
      actionId: action.id,
    }),
  ).toEqual(first);
});
test("late day results cannot resurrect deleted source or its cached summaries", async () => {
  await record();
  let release!: () => void;
  ports.summarize = async () => {
    await new Promise<void>((r) => {
      release = r;
    });
    return { summary: "private late", citations: [], actions: [] };
  };
  const pending = service.day(day);
  await f.recordings.delete({
    ownerId: "owner",
    id: "meeting",
    expectedRevision: 2,
  });
  release();
  await expect(pending).rejects.toMatchObject({ code: "SOURCE_CHANGED" });
  expect(f.db.read((sql) => sql.all("SELECT * FROM personal_media_blocks"))).toEqual([]);
  expect(service.list({ ownerId: "owner" })).toEqual([]);
});
test("week switches and partial source failure are visible, not an all-or-nothing failure", async () => {
  await record();
  ports.weekSources = [
    {
      id: "calendar",
      collect: async () => {
        throw new Error("unavailable");
      },
    },
    {
      id: "tasks",
      collect: async () => [{ recordingId: "task", sequence: 0, text: "done" }],
    },
  ];
  const review = await service.week({
    ...day,
    sourceIds: ["recordings", "calendar"],
  });
  expect(review.sources).toEqual(
    expect.arrayContaining([
      { id: "calendar", status: "failed", detail: "unavailable" },
      { id: "tasks", status: "off" },
    ]),
  );
  expect(review.summary).toContain("words");
});
test("timezone windows handle DST; gaps/ambiguous wall times and overlapping schedules are rejected", async () => {
  const spring = dayWindow("2026-03-08", "America/New_York");
  expect(Date.parse(spring.to) - Date.parse(spring.from)).toBe(23 * 3600000);
  expect(() => localInstant("2026-03-08", "02:30", "America/New_York")).toThrow(
    expect.objectContaining({ code: "NONEXISTENT_LOCAL_TIME" }),
  );
  expect(() => localInstant("2026-11-01", "01:30", "America/New_York")).toThrow(
    expect.objectContaining({ code: "AMBIGUOUS_LOCAL_TIME" }),
  );
  const review = await service.day(day);
  const input = {
    ...day,
    id: "s1",
    localTime: "09:00",
    durationMinutes: 30,
    reviewId: review.id,
  };
  await service.schedule(input);
  await expect(service.schedule({ ...input, id: "s2", localTime: "09:15" })).rejects.toMatchObject({
    code: "SCHEDULE_CONFLICT",
  });
  expect(
    await service.voice({
      ownerId: "owner",
      id: review.id,
      expectedRevision: review.revision,
    }),
  ).toEqual({ receiptId: "voice-1" });
});
test("uncertain action/schedule effects are never blindly repeated", async () => {
  const review = await service.day(day);
  ports.schedule = async () => {
    throw new Error("response lost");
  };
  const input = {
    ...day,
    id: "s1",
    localTime: "09:00",
    durationMinutes: 30,
    reviewId: review.id,
  };
  await expect(service.schedule(input)).rejects.toThrow("response lost");
  await expect(service.schedule(input)).rejects.toMatchObject({
    code: "EFFECT_UNKNOWN",
  });
});

test("authoritative final omissions and renamed speakers invalidate cached content", async () => {
  await record();
  await service.day(day);
  f.recordings.finalize({
    ownerId: "owner",
    id: "meeting",
    expectedRevision: 2,
    lines: [],
    speakers: [],
  });
  expect((await service.day(day)).summary).not.toContain("words");
  f.recordings.editTranscript({
    ownerId: "owner",
    id: "meeting",
    expectedRevision: 3,
    lines: [{ sequence: 0, text: "final", speakerId: "s" }],
    speakers: [{ id: "s", name: "Alice" }],
  });
  await service.day(day);
  const count = calls.length;
  f.recordings.editTranscript({
    ownerId: "owner",
    id: "meeting",
    expectedRevision: 4,
    lines: [{ sequence: 0, text: "final", speakerId: "s" }],
    speakers: [{ id: "s", name: "Bob" }],
  });
  await service.day(day);
  expect(calls).toHaveLength(count + 1);
});

test("concurrent confirmation cannot steal a claim and deleted review history is redacted", async () => {
  await record();
  const review = await service.day(day);
  let release!: () => void;
  ports.confirmAction = async () => {
    await new Promise<void>((r) => {
      release = r;
    });
    return { receiptId: "task-1" };
  };
  const input = {
    ownerId: "owner",
    id: review.id,
    expectedRevision: review.revision,
    actionId: review.actions[0]!.id,
  };
  const pending = service.confirmAction(input);
  const claiming = service.get("owner", review.id);
  await expect(
    service.confirmAction({ ...input, expectedRevision: claiming.revision }),
  ).rejects.toMatchObject({ code: "EFFECT_IN_PROGRESS" });
  expect(service.get("owner", review.id).revision).toBe(claiming.revision);
  release();
  const confirmed = await pending;
  service.delete({
    ownerId: "owner",
    id: review.id,
    expectedRevision: confirmed.revision,
  });
  expect(
    JSON.stringify(
      f.store.sync({ ownerId: "owner", after: 0 }).changes.filter((c) => c.kind === "review"),
    ),
  ).not.toContain("words");
  expect(f.db.read((sql) => sql.all("SELECT * FROM personal_media_blocks"))).toEqual([]);
  await expect(service.day(day)).rejects.toMatchObject({ code: "DELETED" });
});

test("schedule claims survive concurrent requests and late deletion without resurrection", async () => {
  const review = await service.day(day);
  let release!: () => void;
  ports.schedule = async () => {
    await new Promise<void>((r) => {
      release = r;
    });
    return { receiptId: "s" };
  };
  const input = {
    ...day,
    id: "s1",
    localTime: "09:00",
    durationMinutes: 30,
    reviewId: review.id,
  };
  const pending = service.schedule(input);
  await expect(service.schedule(input)).rejects.toMatchObject({
    code: "EFFECT_IN_PROGRESS",
  });
  expect(service.getSchedule("owner", "s1").state).toBe("claiming");
  await service.deleteSchedule({
    ownerId: "owner",
    id: "s1",
    expectedRevision: 1,
  });
  release();
  await expect(pending).rejects.toMatchObject({ code: "DELETED" });
  expect(service.listSchedules({ ownerId: "owner" })).toEqual([]);
});

test("bulk source invalidation reaches beyond 1001 reviews without resurrecting tombstones", async () => {
  await record();
  const review = await service.day(day);
  f.db.write((sql) => {
    for (let i = 0; i < 1005; i++) f.store.put(sql, "review", { ...review, id: `review-${i}` });
  });
  await record("meeting", undefined, 1, 2);
  expect(
    f.db.read(
      (sql) =>
        sql.get<{ count: number }>(
          "SELECT COUNT(*) AS count FROM personal_media_entities WHERE kind='review' AND json_extract(payload,'$.state')='ready'",
        )?.count,
    ),
  ).toBe(0);
});

test("reconciled action claims are adopted without sending again", async () => {
  await record();
  const review = await service.day(day);
  ports.confirmAction = async () => {
    throw new Error("response lost");
  };
  const input = {
    ownerId: "owner",
    id: review.id,
    expectedRevision: review.revision,
    actionId: review.actions[0]!.id,
  };
  await expect(service.confirmAction(input)).rejects.toThrow("response lost");
  const unknown = service.get("owner", review.id);
  f.db.write((sql) =>
    sql.run(
      "UPDATE personal_media_receipts SET payload=? WHERE kind='review.action'",
      JSON.stringify({ status: "done", result: { receiptId: "reconciled" } }),
    ),
  );
  expect(
    (
      await service.confirmAction({
        ...input,
        expectedRevision: unknown.revision,
      })
    ).actions[0],
  ).toMatchObject({ status: "confirmed", receiptId: "reconciled" });
});

test("week coverage excludes switched-off recordings and end-exclusive source timestamps", async () => {
  await record();
  ports.weekSources = [
    {
      id: "tasks",
      collect: async () => [
        {
          recordingId: "task",
          sequence: 0,
          text: "outside",
          from: "2026-12-19T00:00:00Z",
          to: "2026-12-19T01:00:00Z",
        },
      ],
    },
  ];
  const review = await service.week({ ...day, sourceIds: ["tasks"] });
  expect(review.summary).not.toContain("outside");
  expect(review.gaps).toEqual([
    { from: "2026-12-12T00:00:00.000Z", to: "2026-12-19T00:00:00.000Z" },
  ]);
});

test("late scheduling after source change is compensated and preserves a verifiable receipt", async () => {
  await record();
  const review = await service.day(day);
  let release!: () => void;
  let canceled = "";
  ports.schedule = async () => {
    await new Promise<void>((r) => {
      release = r;
    });
    return { receiptId: "late-schedule" };
  };
  ports.cancelSchedule = async (input) => {
    canceled = input.receiptId;
  };
  const pending = service.schedule({
    ...day,
    id: "schedule",
    localTime: "09:00",
    durationMinutes: 30,
    reviewId: review.id,
  });
  await record("meeting", undefined, 1, 2);
  release();
  await expect(pending).rejects.toMatchObject({ code: "SOURCE_CHANGED" });
  expect(canceled).toBe("late-schedule");
  expect(service.getSchedule("owner", "schedule").state).toBe("unknown");
  expect(
    f.db.read(
      (sql) =>
        sql.get<{ payload: string }>(
          "SELECT payload FROM personal_media_receipts WHERE kind='review.schedule'",
        )?.payload,
    ),
  ).toContain("late-schedule");
});
