import { userEvent } from "vitest/browser";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { Media } from "./media";
import { mountComponent, rpcFixture } from "./rpc-fixture";
afterEach(cleanup);
test("recording segments load beyond the first window before finalizing original sequence IDs", async () => {
  let rejectNext = true;
  const r = {
    id: "rec",
    title: "Long recording",
    state: "recording",
    revision: 3,
    textRevision: 1,
    finalLines: [],
    speakers: [],
    bookmarks: [],
  };
  const f = rpcFixture({
    "personal-media/recordings.list": [r],
    "personal-media/recordings.segments": (input: { offset?: number }) => {
      if (input.offset && rejectNext) throw new Error("Segment page unavailable");
      return Array.from({ length: input.offset ? 1 : 100 }, (_, i) => ({
        segment: {
          sequence: (input.offset ?? 0) + i + 5,
          startMs: i * 1000,
          endMs: (i + 1) * 1000,
        },
        ack: { bytes: 1, sha256: "a".repeat(64) },
      }));
    },
  });
  mountComponent(<Media />, f);
  await userEvent.click(await screen.findByRole("button", { name: "录音详情：Long recording" }));
  await screen.findByText(/片段 104：/);
  fireEvent.change(screen.getByLabelText("逐字稿（每行一段）"), {
    target: { value: Array(101).fill("Text").join("\n") },
  });
  expect(screen.getByRole("button", { name: "保存逐字稿" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  await userEvent.click(screen.getByRole("button", { name: "加载下一批录音片段" }));
  await screen.findByText(/Segment page unavailable/);
  expect(screen.getByRole("button", { name: "保存逐字稿" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  rejectNext = false;
  await userEvent.click(screen.getByRole("button", { name: "加载下一批录音片段" }));
  await screen.findByText(/片段 105：/);
  expect(
    screen.getByRole("button", { name: "加载下一批录音片段" }).getAttribute("aria-disabled"),
  ).toBe("true");
  await userEvent.click(screen.getByRole("button", { name: "保存逐字稿" }));
  await waitFor(() =>
    expect(
      f.send.mock.calls.some(
        ([v]) =>
          JSON.stringify(v).includes('"operation":"recordings.finalize"') &&
          JSON.stringify(v).includes('"sequence":105'),
      ),
    ).toBe(true),
  );
});
test("weekly review explicitly selects typed sources and calendar is independently enabled", async () => {
  const f = rpcFixture();
  mountComponent(<Media />, f, {
    storage: true,
    mediaSummary: true,
    mediaWeeklyTodos: true,
    mediaWeeklyAssistantRhythm: true,
  });
  await userEvent.click(screen.getByRole("button", { name: "日周回顾" }));
  await userEvent.click(await screen.findByRole("button", { name: "包含待办统计" }));
  await userEvent.click(screen.getByRole("button", { name: "生成周回顾" }));
  await waitFor(() =>
    expect(
      f.send.mock.calls.some(([v]) =>
        JSON.stringify(v).includes('"sourceIds":["recordings","todos"]'),
      ),
    ).toBe(true),
  );
});
test("recording material forms preserve existing references and append typed inputs", async () => {
  const r = {
    id: "rec",
    title: "Meeting",
    kind: "meeting",
    state: "final",
    revision: 3,
    textRevision: 1,
    startedAt: "2026-12-12T00:00:00Z",
    finalLines: [{ sequence: 0, text: "Hello" }],
    speakers: [],
    bookmarks: [],
    materials: [{ id: "old", kind: "document", title: "Original" }],
  };
  const f = rpcFixture({ "personal-media/recordings.list": [r] });
  mountComponent(<Media />, f, { storage: true, mediaMaterials: true });
  await userEvent.click(await screen.findByRole("button", { name: "录音详情：Meeting" }));
  fireEvent.change(await screen.findByLabelText("会议材料标题"), { target: { value: "Notes" } });
  await userEvent.click(screen.getByRole("button", { name: "添加会议材料" }));
  await waitFor(() =>
    expect(
      f.send.mock.calls.some(
        ([v]) =>
          JSON.stringify(v).includes('"title":"Notes"') && JSON.stringify(v).includes('"id":"old"'),
      ),
    ).toBe(true),
  );
});
test("transcription failure stays visible without manufacturing a transcript", async () => {
  const r = {
    id: "rec",
    title: "Meeting",
    state: "final",
    revision: 3,
    textRevision: 1,
    finalLines: [],
    speakers: [],
    bookmarks: [],
  };
  const f = rpcFixture({
    "personal-media/recordings.list": [r],
    "personal-media/recordings.transcribe": () => {
      throw new Error("Transcriber refused");
    },
  });
  mountComponent(<Media />, f, { storage: true, mediaTranscription: true });
  await userEvent.click(await screen.findByRole("button", { name: "录音详情：Meeting" }));
  await userEvent.click(await screen.findByRole("button", { name: "自动转写" }));
  await screen.findByText(/Transcriber refused/);
  expect(screen.queryByText(/主机已返回操作结果/)).toBe(null);
});
test("subscription destinations and grouping persist and state updates carry source signatures", async () => {
  const s = {
    id: "sub",
    sourceId: "feed",
    mode: "push",
    enabled: true,
    revision: 4,
    health: "healthy",
    failures: 0,
    nextAt: "2026-12-12T00:00:00Z",
    groupBy: "thread",
    destinations: { inbox: true, kb: false },
  };
  const f = rpcFixture({
    "personal-media/subscriptions.list": [s],
    "personal-media/subscriptions.items": [
      { id: "item", title: "News", body: "Body", time: "2026-12-12T00:00:00Z", attachments: [] },
    ],
    "personal-media/subscriptions.delivery_health": [
      { id: "item", signature: "b".repeat(64), status: "unknown" },
    ],
  });
  mountComponent(<Media />, f, { storage: true, mediaSubscriptions: true });
  await userEvent.click(screen.getByRole("button", { name: "订阅" }));
  await screen.findByText("News");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "标为已读" }).getAttribute("aria-disabled")).not.toBe(
      "true",
    ),
  );
  await userEvent.click(screen.getByRole("button", { name: "标为已读" }));
  await waitFor(() =>
    expect(
      f.send.mock.calls.some(([v]) =>
        JSON.stringify(v).includes('"signature":"' + "b".repeat(64) + '"'),
      ),
    ).toBe(true),
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "停用订阅" }).getAttribute("aria-disabled")).not.toBe(
      "true",
    ),
  );
  await userEvent.click(screen.getByRole("button", { name: "停用订阅" }));
  await waitFor(() =>
    expect(JSON.stringify(f.send.mock.calls.map(([v]) => v.message.payload))).toContain(
      '"operation":"subscriptions.update"',
    ),
  );
  expect(f.send.mock.calls.map(([v]) => v.message.payload)).toContainEqual(
    expect.objectContaining({
      operation: "subscriptions.update",
      input: expect.objectContaining({
        expectedRevision: 4,
        groupBy: "thread",
        destinations: { inbox: true, kb: false },
      }),
    }),
  );
  expect(
    f.send.mock.calls.some(([v]) => JSON.stringify(v).includes('"limit":100,"offset":0')),
  ).toBe(true);
});
