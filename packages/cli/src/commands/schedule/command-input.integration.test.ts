import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ScheduleRecord } from "./types.js";

const schedule: ScheduleRecord = {
  id: "schedule-1",
  name: null,
  prompt: "task",
  cadence: { type: "cron", expression: "*/5 * * * *" },
  target: { type: "new-agent", config: { provider: "claude", cwd: "/repo" } },
  status: "active",
  createdAt: "2026-12-05T00:00:00.000Z",
  updatedAt: "2026-12-05T00:00:00.000Z",
  nextRunAt: null,
  lastRunAt: null,
  pausedAt: null,
  expiresAt: null,
  maxRuns: null,
  runs: [],
};
const scheduleCreate = vi.fn(async () => ({ requestId: "create", schedule, error: null }));
const scheduleUpdate = vi.fn(async () => ({ requestId: "update", schedule, error: null }));
const close = vi.fn(async () => {});

vi.mock("../../utils/client.js", () => ({
  getDaemonHost: () => "/fixture/home",
  connectToDaemon: async () => ({
    scheduleCreate,
    scheduleUpdate,
    scheduleInspect: async () => ({ requestId: "inspect", schedule, error: null }),
    close,
  }),
}));

import { createScheduleCommand } from "./index.js";

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
});
afterEach(() => vi.restoreAllMocks());

test("create forwards notification JSON and update forwards explicit disable", async () => {
  const config = {
    destination: { channel: "wecom", botId: "b", chatId: "c" },
    condition: "matches",
    pattern: "error",
    content: "result",
  };
  await createScheduleCommand()
    .exitOverride()
    .parseAsync(
      [
        "create",
        "task",
        "--every",
        "5m",
        "--cwd",
        "/repo",
        "--provider",
        "claude",
        "--result-notification",
        JSON.stringify(config),
        "--home",
        "/fixture/home",
      ],
      { from: "user" },
    );
  expect(scheduleCreate).toHaveBeenCalledWith(
    expect.objectContaining({ resultNotification: config }),
  );
  await createScheduleCommand()
    .exitOverride()
    .parseAsync(
      ["update", "schedule-1", "--result-notification", "none", "--home", "/fixture/home"],
      { from: "user" },
    );
  expect(scheduleUpdate).toHaveBeenCalledWith({ id: "schedule-1", resultNotification: null });
});

test.each([
  ["--archive-on-finish", true],
  ["--no-archive-on-finish", false],
] as const)("create forwards assistant and %s to the RPC", async (flag, archiveOnFinish) => {
  await createScheduleCommand()
    .exitOverride()
    .parseAsync(
      [
        "create",
        "task",
        "--every",
        "5m",
        "--cwd",
        "/repo",
        "--provider",
        "claude",
        "--assistant",
        "assistant-1",
        flag,
        "--home",
        "/fixture/home",
      ],
      { from: "user" },
    );
  expect(scheduleCreate).toHaveBeenCalledExactlyOnceWith({
    prompt: "task",
    cadence: { type: "cron", expression: "*/5 * * * *" },
    target: {
      type: "new-agent",
      config: { provider: "claude", cwd: "/repo", assistantId: "assistant-1", archiveOnFinish },
    },
    runOnCreate: false,
  });
  expect(close).toHaveBeenCalledTimes(1);
});

test.each([
  ["--background", true],
  ["--no-background", false],
] as const)("create and update forward %s to the RPC", async (flag, background) => {
  await createScheduleCommand()
    .exitOverride()
    .parseAsync(
      [
        "create",
        "task",
        "--every",
        "5m",
        "--cwd",
        "/repo",
        "--provider",
        "claude",
        flag,
        "--home",
        "/fixture/home",
      ],
      { from: "user" },
    );
  expect(scheduleCreate).toHaveBeenCalledWith({
    prompt: "task",
    cadence: { type: "cron", expression: "*/5 * * * *" },
    target: {
      type: "new-agent",
      config: { provider: "claude", cwd: "/repo", background },
    },
    runOnCreate: false,
  });
  await createScheduleCommand()
    .exitOverride()
    .parseAsync(["update", "schedule-1", flag, "--home", "/fixture/home"], { from: "user" });
  expect(scheduleUpdate).toHaveBeenCalledWith({
    id: "schedule-1",
    newAgentConfig: { background },
  });
});

test("update forwards explicit false values for assistant, archive and cleared limits", async () => {
  await createScheduleCommand()
    .exitOverride()
    .parseAsync(
      [
        "update",
        "schedule-1",
        "--no-assistant",
        "--no-archive-on-finish",
        "--no-max-runs",
        "--no-expires-in",
        "--home",
        "/fixture/home",
      ],
      { from: "user" },
    );
  expect(scheduleUpdate).toHaveBeenCalledExactlyOnceWith({
    id: "schedule-1",
    newAgentConfig: { assistantId: null, archiveOnFinish: false },
    maxRuns: null,
    expiresAt: null,
  });
  expect(close).toHaveBeenCalledTimes(1);
});
