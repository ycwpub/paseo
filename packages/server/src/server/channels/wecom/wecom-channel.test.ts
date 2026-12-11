import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import { WecomChannelSession } from "./wecom-channel-session.js";
import { WecomChannelStore } from "./wecom-channel-store.js";

const roots: string[] = [];

function createLogger() {
  return pino({ level: "silent" });
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("WecomChannelStore", () => {
  it("returns null before any configuration", () => {
    const paseoHome = mkdtempSync(path.join(os.tmpdir(), "paseo-wecom-store-"));
    roots.push(paseoHome);
    const store = new WecomChannelStore({ paseoHome, logger: createLogger() });
    expect(store.getConfig()).toBeNull();
  });

  it("persists config in a 0600 private file and never exposes secret", () => {
    const paseoHome = mkdtempSync(path.join(os.tmpdir(), "paseo-wecom-store-"));
    roots.push(paseoHome);
    const store = new WecomChannelStore({ paseoHome, logger: createLogger() });

    store.configure({ botId: "bot-123", secret: "s3cret", enabled: true });

    const filePath = store.getFilePath();
    expect(statSync(filePath).mode & 0o777).toBe(0o600);
    expect(readFileSync(filePath, "utf8")).toContain("s3cret");

    const config = store.getConfig();
    expect(config).toEqual({ botId: "bot-123", enabled: true, hasSecret: true });
    expect(config).not.toHaveProperty("secret");
    expect(store.getSecret()).toBe("s3cret");

    const reloaded = new WecomChannelStore({ paseoHome, logger: createLogger() });
    expect(reloaded.getConfig()).toEqual({ botId: "bot-123", enabled: true, hasSecret: true });
  });

  it("supports partial updates", () => {
    const paseoHome = mkdtempSync(path.join(os.tmpdir(), "paseo-wecom-store-"));
    roots.push(paseoHome);
    const store = new WecomChannelStore({ paseoHome, logger: createLogger() });

    store.configure({ botId: "bot-1", secret: "s1" });
    store.configure({ enabled: true });
    expect(store.getConfig()).toEqual({ botId: "bot-1", enabled: true, hasSecret: true });

    expect(() => store.configure({ botId: "bot-2" })).toThrow("wecom_new_secret_required");
    store.configure({ botId: "bot-2", secret: "s2" });
    expect(store.getConfig()).toEqual({
      botId: "bot-2",
      enabled: true,
      hasSecret: true,
      allowedUsers: [],
    });
  });
});

describe("WecomChannelSession", () => {
  it("serves get_config and set_config without leaking secret", () => {
    const paseoHome = mkdtempSync(path.join(os.tmpdir(), "paseo-wecom-session-"));
    roots.push(paseoHome);
    const store = new WecomChannelStore({ paseoHome, logger: createLogger() });
    const emit = vi.fn();
    const session = new WecomChannelSession({
      host: { emit },
      store,
      logger: createLogger(),
    });

    session.handleRequest({
      type: "channel.wecom.set_config.request",
      requestId: "r-1",
      botId: "bot-9",
      secret: "top-secret",
      enabled: true,
    });

    expect(emit).toHaveBeenCalledTimes(1);
    const setResponse = emit.mock.calls[0]![0] as SessionOutboundMessage;
    expect(setResponse.type).toBe("channel.wecom.set_config.response");
    if (setResponse.type !== "channel.wecom.set_config.response") {
      throw new Error("unexpected response type");
    }
    expect(setResponse.payload.config).toEqual({
      botId: "bot-9",
      enabled: true,
      hasSecret: true,
    });
    expect(JSON.stringify(setResponse)).not.toContain("top-secret");

    emit.mockClear();
    session.handleRequest({
      type: "channel.wecom.get_config.request",
      requestId: "r-2",
    });

    expect(emit).toHaveBeenCalledTimes(1);
    const getResponse = emit.mock.calls[0]![0] as SessionOutboundMessage;
    expect(getResponse.type).toBe("channel.wecom.get_config.response");
    if (getResponse.type !== "channel.wecom.get_config.response") {
      throw new Error("unexpected response type");
    }
    expect(getResponse.payload.config).toEqual({
      botId: "bot-9",
      enabled: true,
      hasSecret: true,
    });
    expect(JSON.stringify(getResponse)).not.toContain("top-secret");
  });
});
