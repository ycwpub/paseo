import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { larkDispatchServicePaths, runLocalLarkDispatch } from "./lark-dispatch-command.js";
import { LarkDispatchService } from "./lark-dispatch-service.js";

const directories: string[] = [];
afterEach(() =>
  directories.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })),
);

function paseoHome(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "lark-dispatch-cmd-"));
  directories.push(dir);
  return dir;
}

function registerInput(home: string) {
  return {
    operation: "register" as const,
    paseoHome: home,
    source: { principal: "union-reporter", sessionId: "session-a", returnAddress: "chat-a" },
    target: { botId: "bot", appId: "app", chatId: "chat", deliveryId: "task-a" },
    taskId: "task-1",
  };
}

describe("runLocalLarkDispatch", () => {
  it("registers, gets and lists the same ledger", () => {
    const home = paseoHome();
    const registered = runLocalLarkDispatch(registerInput(home));
    expect(registered).toMatchObject({
      operation: "register",
      dispatchId: expect.any(String),
      capability: expect.any(String),
      record: expect.objectContaining({ status: "registered", taskId: "task-1" }),
    });
    const got = runLocalLarkDispatch({
      operation: "get",
      paseoHome: home,
      dispatchId: registered.dispatchId,
    });
    expect(got).toMatchObject({
      operation: "get",
      dispatchId: registered.dispatchId,
      record: expect.objectContaining({ status: "registered" }),
    });
    const listed = runLocalLarkDispatch({ operation: "list", paseoHome: home });
    expect(listed).toEqual({ operation: "list", records: [registered.record] });
  });

  it("shares the same ledger across restarts", () => {
    const home = paseoHome();
    const registered = runLocalLarkDispatch(registerInput(home));
    // 每次调用都重新构造 LarkDispatchService，等价于重启后读取同一账本。
    const afterRestart = runLocalLarkDispatch({
      operation: "get",
      paseoHome: home,
      dispatchId: registered.dispatchId,
    });
    expect(afterRestart).toMatchObject({
      dispatchId: registered.dispatchId,
      record: expect.objectContaining({ status: "registered" }),
    });
  });

  it("throws a readable error for an unknown dispatch id", () => {
    const home = paseoHome();
    expect(() =>
      runLocalLarkDispatch({ operation: "get", paseoHome: home, dispatchId: "missing" }),
    ).toThrow("Lark dispatch not found: missing");
  });

  it("lists only active (non-terminal) dispatches", () => {
    const home = paseoHome();
    const registered = runLocalLarkDispatch(registerInput(home));
    // 用 service 直接推进到终态（cancel），验证 list 只返回非终态记录。
    const service = new LarkDispatchService(larkDispatchServicePaths(home));
    service.cancel(registered.dispatchId);
    expect(runLocalLarkDispatch({ operation: "list", paseoHome: home })).toEqual({
      operation: "list",
      records: [],
    });
  });

  it("writes private 0600 ledger and secret files", () => {
    const home = paseoHome();
    runLocalLarkDispatch(registerInput(home));
    const paths = larkDispatchServicePaths(home);
    expect(statSync(paths.filePath).mode & 0o777).toBe(0o600);
    expect(statSync(paths.secretPath).mode & 0o777).toBe(0o600);
  });
});
