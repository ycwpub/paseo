import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { ScheduleService, type ScheduleServiceOptions } from "./service.js";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "schedule-notification-service-"));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});
const notification = {
  destination: { channel: "wecom" as const, botId: "bot", chatId: "chat" },
  condition: "always" as const,
  content: "result" as const,
};
function service(extra: Partial<ScheduleServiceOptions> = {}) {
  return new ScheduleService({
    paseoHome: home,
    logger: createTestLogger(),
    agentManager: {} as never,
    agentStorage: {} as never,
    createAgent: vi.fn() as never,
    createDirectoryWorkspace: vi.fn() as never,
    createPaseoWorktreeWorkspace: vi.fn() as never,
    archiveWorkspace: vi.fn(),
    ...extra,
  });
}
it("notifies using terminated Bash stdout and retains stderr only in history", async () => {
  const sender = vi.fn(async () => ({ messageId: null }));
  const scheduler = service({ notificationSender: sender });
  const schedule = await scheduler.create({
    prompt: "printf '最终结果'; printf '诊断信息' >&2",
    cadence: { type: "every", everyMs: 60000 },
    target: { type: "bash", config: { cwd: home } },
    resultNotification: notification,
  });
  await scheduler.runOnce(schedule.id);
  const run = (await scheduler.logs(schedule.id))[0];
  expect(run).toMatchObject({
    status: "succeeded",
    finalOutput: "最终结果",
    notification: { status: "sent", text: "最终结果" },
  });
  expect(run.output).toContain("诊断信息");
  expect(sender).toHaveBeenCalledWith(expect.objectContaining({ text: "最终结果" }));
});
it("keeps successful execution when notification fails", async () => {
  const scheduler = service({
    notificationSender: async () => {
      throw new Error("机器人停用");
    },
  });
  const schedule = await scheduler.create({
    prompt: "printf 'ok'",
    cadence: { type: "every", everyMs: 60000 },
    target: { type: "bash", config: { cwd: home } },
    resultNotification: notification,
  });
  await scheduler.runOnce(schedule.id);
  expect((await scheduler.logs(schedule.id))[0]).toMatchObject({
    status: "succeeded",
    error: null,
    notification: { status: "failed", reason: "机器人停用" },
  });
});
it("editing a running task changes the next run and preserves its current snapshot", async () => {
  let finish: (result: { agentId: null; output: string; finalOutput: string }) => void = () => {};
  let started: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  const sender = vi.fn(async () => ({ messageId: "m" }));
  const scheduler = service({
    notificationSender: sender,
    runner: () =>
      new Promise((resolve) => {
        finish = resolve;
        started();
      }),
  });
  const schedule = await scheduler.create({
    prompt: "check",
    cadence: { type: "every", everyMs: 60000 },
    target: { type: "bash", config: { cwd: home } },
    resultNotification: notification,
  });
  const running = scheduler.runOnce(schedule.id);
  await ready;
  await scheduler.update({ id: schedule.id, resultNotification: null });
  finish({ agentId: null, output: "tools", finalOutput: "final" });
  await running;
  expect(sender).toHaveBeenCalledWith(expect.objectContaining({ text: "final" }));
  expect((await scheduler.inspect(schedule.id)).resultNotification).toBeNull();
});
it("legacy schedules never notify", async () => {
  const sender = vi.fn();
  const scheduler = service({ notificationSender: sender });
  const schedule = await scheduler.create({
    prompt: "printf ok",
    cadence: { type: "every", everyMs: 60000 },
    target: { type: "bash", config: { cwd: home } },
  });
  await scheduler.runOnce(schedule.id);
  expect(sender).not.toHaveBeenCalled();
});
it("invalid regex cannot be saved", async () => {
  await expect(
    service().create({
      prompt: "check",
      cadence: { type: "every", everyMs: 60000 },
      target: { type: "bash", config: { cwd: home } },
      resultNotification: { ...notification, pattern: "(" },
    }),
  ).rejects.toThrow("正则表达式无效");
});
