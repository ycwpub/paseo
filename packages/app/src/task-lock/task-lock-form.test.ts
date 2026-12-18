import { describe, expect, test } from "vitest";
import {
  buildTaskLockConfigFromForm,
  defaultTaskLockFormValue,
  taskLockFormValueFromConfig,
} from "./task-lock-form";

describe("task lock form helpers", () => {
  test("disabled task lock saves null and ignores other fields", () => {
    expect(
      buildTaskLockConfigFromForm({ ...defaultTaskLockFormValue(), server: "", key: "" }),
    ).toBeNull();
  });

  test("enabled task lock builds config and trims fields", () => {
    expect(
      buildTaskLockConfigFromForm({
        enabled: true,
        server: " 127.0.0.1:6767 ",
        key: " model ",
        ttlSeconds: "120",
      }),
    ).toEqual({ enabled: true, server: "127.0.0.1:6767", key: "model", ttlSeconds: 120 });
  });

  test("validates server, key and ttl", () => {
    const base = { enabled: true, server: "local", key: "model", ttlSeconds: "600" };
    expect(() => buildTaskLockConfigFromForm({ ...base, server: " " })).toThrow("服务地址");
    expect(() => buildTaskLockConfigFromForm({ ...base, server: "http://" })).toThrow("格式无效");
    expect(() => buildTaskLockConfigFromForm({ ...base, key: " " })).toThrow("限流 Key");
    expect(() => buildTaskLockConfigFromForm({ ...base, ttlSeconds: "0" })).toThrow("过期时间");
    expect(() => buildTaskLockConfigFromForm({ ...base, ttlSeconds: "1.5" })).toThrow("过期时间");
    expect(() => buildTaskLockConfigFromForm({ ...base, ttlSeconds: "86401" })).toThrow("过期时间");
  });

  test("reopens saved config and defaults to disabled when missing", () => {
    expect(
      taskLockFormValueFromConfig({
        enabled: true,
        server: "http://lock:9000",
        key: "model",
        ttlSeconds: 90,
      }),
    ).toEqual({ enabled: true, server: "http://lock:9000", key: "model", ttlSeconds: "90" });
    expect(taskLockFormValueFromConfig(null)).toEqual(defaultTaskLockFormValue());
  });
});
