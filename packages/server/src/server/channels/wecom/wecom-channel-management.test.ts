import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WecomChannelService } from "./wecom-channel-service.js";
import { WecomChannelSession } from "./wecom-channel-session.js";
import { WecomChannelStore } from "./wecom-channel-store.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function setup(configure: ReturnType<typeof vi.fn>, canManage: () => boolean) {
  const paseoHome = mkdtempSync(path.join(os.tmpdir(), "paseo-wecom-management-"));
  roots.push(paseoHome);
  const logger = pino({ level: "silent" });
  const store = new WecomChannelStore({ paseoHome, logger });
  const emit = vi.fn();
  const session = new WecomChannelSession({
    host: { emit },
    store,
    logger,
    service: { configure } as unknown as WecomChannelService,
    canManage,
  });
  return { session, emit, store };
}

const request = {
  type: "channel.wecom.set_config.request" as const,
  requestId: "management",
  botId: "bot-id",
  secret: "private-secret",
};

describe("企业微信配置保存实时管理权限", () => {
  it("在派发保存前拒绝已撤销权限", async () => {
    const configure = vi.fn();
    const context = setup(configure, () => false);
    context.session.handleRequest(request);
    await vi.waitFor(() => expect(context.emit).toHaveBeenCalledOnce());
    expect(configure).not.toHaveBeenCalled();
    expect(context.store.getConfig()).toBeNull();
  });

  it("传入当前操作的实时权限函数，等待期间撤权不落盘", async () => {
    let management = true;
    let release!: () => void;
    let captured!: () => boolean;
    const configure = vi.fn(async (_input: unknown, canManage: () => boolean) => {
      captured = canManage;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      if (!canManage()) throw new Error("wecom_management_required");
      return { botId: "bot-id", enabled: false, hasSecret: true };
    });
    const context = setup(configure, () => management);
    context.session.handleRequest(request);
    expect(captured).toBeTypeOf("function");
    expect(captured()).toBe(true);
    management = false;
    expect(captured()).toBe(false);
    release();
    await vi.waitFor(() => expect(context.emit).toHaveBeenCalledOnce());
    expect(context.emit.mock.calls[0]![0].payload.config).toBeNull();
    expect(context.store.getConfig()).toBeNull();
  });

  it("服务返回前撤权时不回传配置成功", async () => {
    let management = true;
    let finish!: (value: unknown) => void;
    const configure = vi.fn(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const context = setup(configure, () => management);
    context.session.handleRequest(request);
    management = false;
    finish({ botId: "bot-id", enabled: false, hasSecret: true });
    await vi.waitFor(() => expect(context.emit).toHaveBeenCalledOnce());
    expect(context.emit.mock.calls[0]![0].payload.config).toBeNull();
  });
});
