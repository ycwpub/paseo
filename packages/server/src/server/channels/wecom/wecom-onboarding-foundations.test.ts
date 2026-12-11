import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, expect, it } from "vitest";
import { WecomChannelStore } from "./wecom-channel-store.js";
import { isWecomSubscribeSuccess, parseWecomFrame } from "./wecom-protocol.js";

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

it("accepts official cmd-less ACKs but never assumes absent errcode means authentication", () => {
  const ack = parseWecomFrame({ headers: { req_id: "auth" }, errcode: 0 });
  expect(ack).not.toBeNull();
  expect(isWecomSubscribeSuccess(ack!, "auth")).toBe(true);
  expect(isWecomSubscribeSuccess(ack!, "other")).toBe(false);
  expect(
    isWecomSubscribeSuccess(
      parseWecomFrame({
        cmd: "aibot_subscribe",
        headers: { req_id: "auth" },
        body: {},
      })!,
      "auth",
    ),
  ).toBe(false);
});

it("rejects changing bot without a replacement secret and resets old identity evidence", () => {
  const paseoHome = mkdtempSync(path.join(os.tmpdir(), "wecom-foundations-"));
  roots.push(paseoHome);
  const store = new WecomChannelStore({ paseoHome, logger: pino({ level: "silent" }) });
  store.configure({
    botId: "one",
    secret: "private-one",
    enabled: true,
    ownerUserId: "owner",
    allowedUsers: ["owner"],
    verifiedAt: 100,
    name: "Local name",
    provider: "codex",
  });
  expect(() => store.configure({ botId: "two" })).toThrow("wecom_new_secret_required");
  expect(store.getConfig()?.ownerUserId).toBe("owner");
  store.configure({ botId: "two", secret: "private-two" });
  expect(store.getConfig()).toMatchObject({ botId: "two", allowedUsers: [] });
  expect(store.getConfig()?.ownerUserId).toBeUndefined();
  expect(store.getConfig()?.verifiedAt).toBeUndefined();
  expect(statSync(store.getFilePath()).mode & 0o777).toBe(0o600);
  expect(readFileSync(store.getFilePath(), "utf8")).toContain("private-two");
  expect(
    new WecomChannelStore({ paseoHome, logger: pino({ level: "silent" }) }).getConfig(),
  ).toEqual(store.getConfig());
  expect(JSON.stringify(store.getConfig())).not.toContain("private");
});

it("rejects wildcard and malformed user evidence without partially persisting", () => {
  const paseoHome = mkdtempSync(path.join(os.tmpdir(), "wecom-foundations-"));
  roots.push(paseoHome);
  const store = new WecomChannelStore({ paseoHome, logger: pino({ level: "silent" }) });
  expect(() => store.configure({ botId: "one", secret: "secret", allowedUsers: ["*"] })).toThrow();
  expect(store.getConfig()).toBeNull();
});
