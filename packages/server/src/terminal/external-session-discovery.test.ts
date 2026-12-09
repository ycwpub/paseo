import { describe, expect, it } from "vitest";
import { discoverExternalSessions, type ProcessSnapshot } from "./external-session-discovery.js";

function process(overrides: Partial<ProcessSnapshot> = {}): ProcessSnapshot {
  return {
    pid: 1001,
    startTime: 1_000_000,
    executable: "/usr/bin/zsh",
    uid: 501,
    sourceEndpoint: "/dev/ttys001",
    nativeSession: null,
    ...overrides,
  };
}

describe("external terminal candidates", () => {
  it("excludes system processes, missing endpoints and incomplete identities", () => {
    const sessions = discoverExternalSessions([
      process({ pid: 1, executable: "/sbin/launchd", sourceEndpoint: null }),
      process({ pid: 2, sourceEndpoint: "" }),
      process({ pid: 3, sourceEndpoint: "   " }),
      process({ pid: 4, executable: " " }),
      process({ pid: 5, startTime: 0 }),
      process({ pid: 0 }),
      process({ pid: 1, sourceEndpoint: "/dev/ttys002" }),
      process(),
    ]);
    expect(sessions.map((session) => session.identity.pid)).toEqual([1001]);
  });

  it("counts hidden endpoint owners before determining input exclusivity", () => {
    const sessions = discoverExternalSessions([
      process(),
      process({ pid: 1002, executable: "" }),
      process({ pid: 1003, sourceEndpoint: "/dev/ttys003" }),
    ]);
    expect(sessions).toMatchObject([
      { identity: { pid: 1001 }, exclusiveLease: false, shared: true },
      { identity: { pid: 1003 }, exclusiveLease: true, shared: false },
    ]);
  });
});
