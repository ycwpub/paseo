import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { SessionInboundMessage } from "../messages.js";
import { ExecutionProfileSession } from "./execution-profile-session.js";
import type { ExecutionProfileRuntime } from "./execution-profile-runtime.js";

function createTempHome(): string {
  return mkdtempSync(path.join(tmpdir(), "paseo-exec-profile-session-"));
}

function makeSession(runtime: ExecutionProfileRuntime | undefined) {
  const emitted: unknown[] = [];
  const session = new ExecutionProfileSession(runtime, (message) => emitted.push(message));
  return {
    session,
    last: () => emitted[emitted.length - 1],
    all: () => emitted,
  };
}

describe("ExecutionProfileSession", () => {
  it("文件不存在时 get 返回默认配置", () => {
    const home = createTempHome();
    try {
      const { session, last } = makeSession({ paseoHome: home });
      session.dispatch({
        type: "executionProfile.get.request",
        requestId: "g1",
      } as SessionInboundMessage);
      expect(last()).toMatchObject({
        type: "executionProfile.get.response",
        payload: { requestId: "g1", zeroInjection: false },
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("set 后 get 一致", () => {
    const home = createTempHome();
    try {
      const { session, last } = makeSession({ paseoHome: home });
      session.dispatch({
        type: "executionProfile.set.request",
        requestId: "s1",
        zeroInjection: true,
      } as SessionInboundMessage);
      expect(last()).toMatchObject({
        type: "executionProfile.set.response",
        payload: { requestId: "s1", zeroInjection: true },
      });
      session.dispatch({
        type: "executionProfile.get.request",
        requestId: "g2",
      } as SessionInboundMessage);
      expect(last()).toMatchObject({
        type: "executionProfile.get.response",
        payload: { requestId: "g2", zeroInjection: true },
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("非法写（paseoHome 落在普通文件下）传播中文错误", () => {
    const base = createTempHome();
    const block = path.join(base, "block");
    writeFileSync(block, "x");
    try {
      const { session } = makeSession({ paseoHome: path.join(block, "sub") });
      expect(() =>
        session.dispatch({
          type: "executionProfile.set.request",
          requestId: "s2",
          zeroInjection: true,
        } as SessionInboundMessage),
      ).toThrowError("执行配置保存失败");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it("非 executionProfile.* 消息不处理", () => {
    const { session, all } = makeSession(undefined);
    const result = session.dispatch({
      type: "daemon.get_status.request",
      requestId: "x",
    } as SessionInboundMessage);
    expect(result).toBeUndefined();
    expect(all()).toHaveLength(0);
  });
});
