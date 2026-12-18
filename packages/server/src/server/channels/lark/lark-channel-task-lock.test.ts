import { describe, expect, test, vi } from "vitest";
import type { TaskLockConfig } from "@getpaseo/protocol/task-lock";
import type { TaskLockCoordinator, TaskLockLease } from "../../task-lock/coordinator.js";
import { LarkChannelService } from "./lark-channel-service.js";

const CONFIG: TaskLockConfig = {
  enabled: true,
  server: "local",
  key: "model",
  ttlSeconds: 60,
};

interface FakeLarkTaskLockService {
  taskLockLeases: Map<string, TaskLockLease>;
  taskLockAcquires: Map<string, Promise<boolean>>;
  taskLockCoordinator: Pick<TaskLockCoordinator, "acquire"> & {
    acquire: ReturnType<typeof vi.fn>;
  };
  logger: {
    warn: ReturnType<typeof vi.fn>;
    info: ReturnType<typeof vi.fn>;
    debug: ReturnType<typeof vi.fn>;
  };
  substituteTaskStore: { get: (taskId: string) => { status: string } | null };
  groupMessageProcessorTaskStore: { get: (taskId: string) => { status: string } | null };
  ensureTaskLock(taskId: string, config: TaskLockConfig | null, owner: string): Promise<boolean>;
  handleTaskLockTaskChange(event: { taskId: string; task: { status: string } | null }): void;
}

function createLease(key = "model"): TaskLockLease & { release: ReturnType<typeof vi.fn> } {
  return {
    key,
    token: "token",
    expiresAt: Date.now() + 60_000,
    release: vi.fn(async () => {}),
  };
}

function createFakeService(input: {
  acquire: ReturnType<typeof vi.fn>;
  taskStatus?: (taskId: string) => string | null;
}): FakeLarkTaskLockService {
  const service = Object.create(LarkChannelService.prototype) as FakeLarkTaskLockService;
  service.taskLockLeases = new Map();
  service.taskLockAcquires = new Map();
  service.taskLockCoordinator = { acquire: input.acquire };
  service.logger = { warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
  service.substituteTaskStore = {
    get: (taskId) => {
      const status = input.taskStatus?.(taskId);
      return status ? { status } : null;
    },
  };
  service.groupMessageProcessorTaskStore = { get: () => null };
  return service;
}

describe("LarkChannelService task locks", () => {
  test("acquires once per active task and releases when the task is no longer active", async () => {
    const activeLease = createLease();
    const earliestAcquire = vi.fn(async () => activeLease);
    const active = createFakeService({
      acquire: earliestAcquire,
      taskStatus: (taskId) => (taskId === "task-active" ? "pending" : "paused"),
    });

    expect(await active.ensureTaskLock("task-active", CONFIG, "lark:substitute:task-active")).toBe(
      true,
    );
    expect(earliestAcquire).toHaveBeenCalledWith(CONFIG, {
      owner: "lark:substitute:task-active",
    });
    expect(await active.ensureTaskLock("task-active", CONFIG, "retry")).toBe(true);
    expect(earliestAcquire).toHaveBeenCalledTimes(1);
    expect(active.taskLockLeases.get("task-active")).toBe(activeLease);

    const staleLease = createLease();
    const staleAcquire = vi.fn(async () => staleLease);
    const stale = createFakeService({
      acquire: staleAcquire,
      taskStatus: () => "paused",
    });
    expect(await stale.ensureTaskLock("task-stale", CONFIG, "lark:substitute:task-stale")).toBe(
      false,
    );
    expect(staleLease.release).toHaveBeenCalledTimes(1);
    expect(stale.taskLockLeases.has("task-stale")).toBe(false);
    expect(staleAcquire).toHaveBeenCalledTimes(1);
  });

  test("skips disabled configs and releases leases when tasks leave pending or running", async () => {
    const acquire = vi.fn(async () => createLease());
    const service = createFakeService({ acquire, taskStatus: () => "running" });
    expect(await service.ensureTaskLock("task-1", { ...CONFIG, enabled: false }, "owner")).toBe(
      true,
    );
    expect(await service.ensureTaskLock("task-1", null, "owner")).toBe(true);
    expect(acquire).not.toHaveBeenCalled();

    const lease = createLease();
    service.taskLockLeases.set("task-1", lease);
    service.handleTaskLockTaskChange({ taskId: "task-1", task: { status: "running" } });
    expect(lease.release).not.toHaveBeenCalled();
    service.handleTaskLockTaskChange({ taskId: "task-1", task: { status: "pending" } });
    expect(lease.release).not.toHaveBeenCalled();

    service.handleTaskLockTaskChange({ taskId: "task-1", task: { status: "completed" } });
    await vi.waitFor(() => expect(lease.release).toHaveBeenCalledTimes(1));
    expect(service.taskLockLeases.has("task-1")).toBe(false);

    const hiddenLease = createLease();
    service.taskLockLeases.set("task-2", hiddenLease);
    service.handleTaskLockTaskChange({ taskId: "task-2", task: null });
    await vi.waitFor(() => expect(hiddenLease.release).toHaveBeenCalledTimes(1));
    expect(service.taskLockLeases.has("task-2")).toBe(false);
  });
});
