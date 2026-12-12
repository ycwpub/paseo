import { expect, test } from "vitest";
import { selfControlBlockReason } from "./self-guard.js";

test("blocks an agent stopping its own daemon, but allows a separate sandbox", () => {
  const env = { PASEO_AGENT_ID: "agent-1", PASEO_AGENT_DAEMON_HOME: "/tmp/production" };
  expect(
    selfControlBlockReason("restart", { kind: "instance", home: "/tmp/production" }, env),
  ).toContain("agent-1");
  expect(
    selfControlBlockReason("stop", { kind: "instance", home: "/tmp/sandbox" }, env),
  ).toBeUndefined();
});

test("human commands and explicit overrides retain control", () => {
  const target = { kind: "instance", home: "/tmp/production" } as const;
  expect(selfControlBlockReason("stop", target, {})).toBeUndefined();
  expect(
    selfControlBlockReason("restart", target, {
      PASEO_AGENT_ID: "a",
      PASEO_ALLOW_SELF_RESTART: "1",
    }),
  ).toBeUndefined();
  expect(selfControlBlockReason("stop", target, { PASEO_AGENT_ID: "a" })).toContain("隔离");
});

test("normalizes homes and does not mistake an unknown endpoint for a separate host", () => {
  const env = { PASEO_AGENT_ID: "a", PASEO_AGENT_DAEMON_HOME: "/tmp/p/../production" };
  expect(
    selfControlBlockReason("stop", { kind: "instance", home: "/tmp/production" }, env),
  ).toBeDefined();
  expect(
    selfControlBlockReason("restart", { kind: "endpoint", host: "localhost:6767" }, env),
  ).toBeDefined();
});
