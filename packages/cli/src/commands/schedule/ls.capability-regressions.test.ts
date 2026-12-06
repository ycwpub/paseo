import { expect, test } from "vitest";
import { Command } from "commander";
import type { ScheduleListItem } from "./types.js";
import type { DaemonTarget } from "../../utils/daemon-target.js";
import { render } from "../../output/render.js";
import {
  runLsCommand,
  type ScheduleListCommandOptions,
  type ScheduleListDependencies,
} from "./ls.js";
import { createScheduleCommand } from "./index.js";
import { scheduleSchema } from "./schema.js";

test.each([true, false])(
  "schedule ls command action forwards --all=%s and daemon selection",
  async (all) => {
    const calls: unknown[] = [];
    const args = ["ls", "--home", "/fixture/schedules", "--json"];
    if (all) args.push("--all");
    await createScheduleCommand(async (options) => {
      calls.push({ all: options.all, target: options.daemonTarget, json: options.json });
      return { type: "list", data: [], schema: scheduleSchema };
    })
      .exitOverride()
      .parseAsync(args, { from: "user" });
    expect(calls).toEqual([
      {
        all: all ? true : undefined,
        target: { kind: "instance", home: "/fixture/schedules" },
        json: true,
      },
    ]);
  },
);

function scheduleFixture(id: string, target: ScheduleListItem["target"]): ScheduleListItem {
  return {
    id,
    target,
    name: id,
    cadence: { type: "cron", expression: "*/5 * * * *" },
    status: "active",
    nextRunAt: null,
    lastRunAt: null,
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:00.000Z",
    pausedAt: null,
    expiresAt: null,
    maxRuns: null,
  };
}

const schedules = [
  scheduleFixture("new", { type: "new-agent", config: { provider: "claude", cwd: "/repo" } }),
  scheduleFixture("bash", { type: "bash", config: { cwd: "/repo", shell: "/bin/bash" } }),
  scheduleFixture("agent", { type: "agent", agentId: "existing-agent" }),
  scheduleFixture("self", { type: "self", agentId: "self-agent" }),
];
const daemonTarget: DaemonTarget = { kind: "endpoint", host: "schedules.test:6779" };

function listFixture(items = schedules, error: string | null = null) {
  const hints: string[] = [];
  const targets: DaemonTarget[] = [];
  let closed = 0;
  const dependencies: ScheduleListDependencies = {
    connect: async (target) => {
      targets.push(target);
      return {
        host: "schedules.test:6779",
        client: {
          scheduleList: async () => ({ requestId: "list", schedules: items, error }),
          close: async () => {
            closed += 1;
          },
        },
      };
    },
    writeHint: (message) => {
      hints.push(message);
    },
  };
  return { dependencies, hints, targets, closed: () => closed };
}

test("schedule ls registers explicit --all alongside current daemon and JSON options", () => {
  const list = createScheduleCommand().commands.find((command) => command.name() === "ls");
  expect(list?.options.map((option) => option.long)).toEqual(
    expect.arrayContaining(["--all", "--json", "--host", "--home"]),
  );
});

test("--all exposes all existing-agent targets without losing new-agent or bash schedules", async () => {
  const fixture = listFixture();
  const result = await runLsCommand(
    { daemonTarget, all: true },
    new Command(),
    fixture.dependencies,
  );
  expect(result.data.map((row) => row.id)).toEqual(["new", "bash", "agent", "self"]);
  expect(result.data.map((row) => row.target)).toEqual([
    "new-agent:claude",
    "bash:/repo",
    "agent:existin",
    "self:self-ag",
  ]);
  expect(fixture.hints).toEqual([]);
  expect(fixture.targets).toEqual([daemonTarget]);
  expect(fixture.closed()).toBe(1);
});

test("default human output preserves filtering and reports the exact hidden count", async () => {
  const fixture = listFixture();
  const result = await runLsCommand({ daemonTarget }, new Command(), fixture.dependencies);
  expect(result.data.map((row) => row.id)).toEqual(["new", "bash"]);
  expect(fixture.hints).toEqual([
    "Schedules targeting existing agents: 2 hidden. Use --all to include them.",
  ]);
  expect(fixture.closed()).toBe(1);
});

test.each([
  { json: true },
  { format: "json" },
  { format: "yaml" },
  { quiet: true },
  { outputSchema: "id" },
] satisfies Partial<ScheduleListCommandOptions>[])(
  "machine/quiet output %j never emits a hidden hint",
  async (options) => {
    const fixture = listFixture();
    const result = await runLsCommand(
      { daemonTarget, ...options },
      new Command(),
      fixture.dependencies,
    );
    expect(result.data.map((row) => row.id)).toEqual(["new", "bash"]);
    expect(fixture.hints).toEqual([]);
    expect(
      JSON.parse(render(result, { format: "json" })).map((row: { id: string }) => row.id),
    ).toEqual(["new", "bash"]);
  },
);

test("--all JSON output retains existing-agent rows with no stderr hint", async () => {
  const fixture = listFixture();
  const result = await runLsCommand(
    { daemonTarget, all: true, json: true },
    new Command(),
    fixture.dependencies,
  );
  expect(
    JSON.parse(render(result, { format: "json" })).map((row: { id: string }) => row.id),
  ).toEqual(["new", "bash", "agent", "self"]);
  expect(fixture.hints).toEqual([]);
});

test.each([{ items: [] }, { items: schedules.slice(0, 2) }])(
  "a list with no hidden rows %j emits no hint",
  async ({ items }) => {
    const fixture = listFixture(items);
    await runLsCommand({ daemonTarget }, new Command(), fixture.dependencies);
    expect(fixture.hints).toEqual([]);
  },
);

test("list errors retain the typed failure and close the client", async () => {
  const fixture = listFixture([], "list unavailable");
  await expect(runLsCommand({ daemonTarget }, new Command(), fixture.dependencies)).rejects.toEqual(
    {
      code: "SCHEDULE_LIST_FAILED",
      message: "Failed to list schedules: list unavailable",
    },
  );
  expect(fixture.closed()).toBe(1);
  expect(fixture.hints).toEqual([]);
});
