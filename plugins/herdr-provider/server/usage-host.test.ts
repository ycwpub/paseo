import { expect, test } from "vitest";
import type { AgentUsageSession } from "../../../packages/server/src/server/agent/agent-sdk-types.js";
import { UsageSourceRegistry } from "../../../packages/server/src/server/plugins/usage-sources/index.js";

test.each([true, false])(
  "native identity changes invalidate listed observation accounts (subscriber: %s)",
  async (subscribe) => {
    let session: AgentUsageSession = {
      provider: "herdr",
      env: {},
      sessionKey: "same-host-session",
      nativeSessionId: "native-1",
    };
    const registry = new UsageSourceRegistry(Date.now, 300000, undefined, {
      hasAgent: () => true,
      usageSession: () => session,
    });
    const discoveries: string[] = [];
    registry.register({
      id: "native",
      label: "Native",
      async discover(scope) {
        if (scope.kind !== "session" || !scope.nativeSessionId) return [];
        discoveries.push(scope.nativeSessionId);
        return [{ key: scope.nativeSessionId, input: { nativeSessionId: scope.nativeSessionId } }];
      },
      async fetch() {
        return { status: "available", windows: [{ id: "session", label: "Session", usedPct: 10 }] };
      },
    });
    await registry.listReports({ agentId: "agent" });
    const events: string[] = [];
    if (subscribe) registry.subscribe((entry) => events.push(entry.id));
    session = { ...session, nativeSessionId: "native-2" };
    await registry.observeUsage("agent", {
      sourceId: "native",
      windows: [{ id: "session", label: "Session", usedPct: 90 }],
    });
    expect(events).not.toContain("native:native-1");
    expect(discoveries).toEqual(subscribe ? ["native-1", "native-2"] : ["native-1"]);
    const entries = await registry.listReports({ agentId: "agent" });
    expect(entries.map((entry) => entry.id)).toEqual(["native:native-2"]);
    const report = entries[0]?.report;
    expect(report?.status === "available" && report.windows[0]?.usedPct).toBe(10);
  },
);

test("identity changes during observation discovery cannot merge stale usage", async () => {
  let session: AgentUsageSession = {
    provider: "herdr",
    env: {},
    sessionKey: "host",
    nativeSessionId: "native-1",
  };
  let finish: (() => void) | undefined;
  const registry = new UsageSourceRegistry(Date.now, 300000, undefined, {
    hasAgent: () => true,
    usageSession: () => session,
  });
  registry.register({
    id: "native",
    label: "Native",
    async discover(scope) {
      if (scope.kind === "session")
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
      return [{ key: "account", input: {} }];
    },
    async fetch() {
      return { status: "available", windows: [{ id: "session", label: "Session", usedPct: 10 }] };
    },
  });
  await registry.listReports();
  const events: unknown[] = [];
  registry.subscribe((entry) => events.push(entry));
  const pending = registry.observeUsage("agent", {
    sourceId: "native",
    windows: [{ id: "session", label: "Session", usedPct: 90 }],
  });
  await expect.poll(() => !!finish).toBe(true);
  session = { ...session, nativeSessionId: undefined };
  finish!();
  await pending;
  expect(events).toEqual([]);
});
