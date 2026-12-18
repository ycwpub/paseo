import { describe, expect, test } from "vitest";
import {
  DEFAULT_TASK_LOCK_SERVER,
  DEFAULT_TASK_LOCK_TTL_SECONDS,
  TaskLockConfigSchema,
  isLocalTaskLockServer,
  isTaskLockActive,
  normalizeTaskLockConfig,
  normalizeTaskLockServer,
} from "./task-lock.js";

describe("task-lock protocol", () => {
  test("normalizes defaults and trims fields", () => {
    expect(normalizeTaskLockConfig({ key: " model " })).toEqual({
      enabled: true,
      server: DEFAULT_TASK_LOCK_SERVER,
      key: "model",
      ttlSeconds: DEFAULT_TASK_LOCK_TTL_SECONDS,
    });
    expect(normalizeTaskLockConfig(null)).toBeNull();
    expect(
      normalizeTaskLockConfig({ enabled: false, server: "local", key: "", ttlSeconds: 30 }),
    ).toEqual({
      enabled: false,
      server: "local",
      key: "",
      ttlSeconds: 30,
    });
  });

  test("requires a key only when enabled", () => {
    expect(() => TaskLockConfigSchema.parse({ enabled: true, key: "  " })).toThrow(
      "启用任务锁时必须填写限流 Key",
    );
    expect(() =>
      TaskLockConfigSchema.parse({ enabled: true, key: "model", ttlSeconds: 0 }),
    ).toThrow();
    expect(() =>
      TaskLockConfigSchema.parse({ enabled: true, key: "model", ttlSeconds: 1.5 }),
    ).toThrow();
  });

  test("normalizes server addresses", () => {
    expect(normalizeTaskLockServer("local")).toBe("local");
    expect(isLocalTaskLockServer(" LOCAL ")).toBe(true);
    expect(normalizeTaskLockServer("127.0.0.1:6767")).toBe("http://127.0.0.1:6767");
    expect(normalizeTaskLockServer("https://lock.example.com/")).toBe("https://lock.example.com");
    expect(normalizeTaskLockServer("http://10.0.0.2:8080//")).toBe("http://10.0.0.2:8080");
    expect(() => normalizeTaskLockServer("   ")).toThrow("任务锁服务地址不能为空");
    expect(() => normalizeTaskLockServer("http://")).toThrow("任务锁服务地址格式无效");
  });

  test("detects active task locks", () => {
    expect(isTaskLockActive(null)).toBe(false);
    expect(
      isTaskLockActive({ enabled: false, server: "local", key: "model", ttlSeconds: 60 }),
    ).toBe(false);
    expect(isTaskLockActive({ enabled: true, server: "local", key: " ", ttlSeconds: 60 })).toBe(
      false,
    );
    expect(isTaskLockActive({ enabled: true, server: "local", key: "model", ttlSeconds: 60 })).toBe(
      true,
    );
  });
});
