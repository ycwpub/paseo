// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { RunLivenessReminder } from "@getpaseo/protocol/run-liveness-messages";
import { RunLivenessNotificationConsumer } from "./run-liveness-notification-consumer";
const f = vi.hoisted(() => ({
  supported: true,
  listener: null as ((event: RunLivenessReminder) => void) | null,
  present: vi.fn(async (_payload: unknown, _current?: () => boolean) => true),
  state: {} as object,
  client: {} as Record<string, unknown>,
  snapshot: {} as Record<string, unknown>,
  run: {
    runId: "r",
    runtimeGeneration: 1,
    turnId: "t",
    lastProgressAt: new Date(1000).toISOString(),
    stalled: true,
  },
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => f.supported }));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeSnapshot: () => f.snapshot,
  getHostRuntimeStore: () => ({ getSnapshot: () => f.snapshot }),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: {
    getState: () => ({ sessions: { host: { agents: new Map([["a", { runLiveness: f.run }]]) } } }),
  },
}));
vi.mock("@/utils/os-notifications", () => ({ sendOsNotification: f.present }));
afterEach(() => {
  cleanup();
  f.present.mockClear();
});

it("R1 mounted live consumer deduplicates by run and rechecks connection after awaited notification permission", async () => {
  f.client = {
    getConnectionState: () => f.state,
    supportsRunLiveness: () => f.supported,
    onRunLivenessReminder: (fn: (event: RunLivenessReminder) => void) => {
      f.listener = fn;
      return () => {
        f.listener = null;
      };
    },
  };
  f.state = { status: "connected" };
  f.snapshot = {
    client: f.client,
    connectionStatus: "online",
    clientGeneration: 1,
    connectionEpoch: 1,
    activeConnectionId: "one",
  };
  const view = render(<RunLivenessNotificationConsumer serverId="host" />);
  const reminder = { id: "run-stalled:1:r", agentId: "a", liveness: f.run };
  act(() => {
    f.listener?.(reminder);
    f.listener?.(reminder);
  });
  expect(f.present).toHaveBeenCalledOnce();
  const guard = f.present.mock.calls[0]?.[1];
  expect(guard?.()).toBe(true);
  f.run = { ...f.run, stalled: false };
  expect(guard?.()).toBe(false);
  f.run = { ...f.run, stalled: true };
  f.snapshot = { ...f.snapshot, connectionEpoch: 2 };
  expect(guard?.()).toBe(false);
  view.unmount();
  expect(f.listener).toBeNull();
});

it("R1 mounted consumer is absent on old hosts and ignores foreign run reminders", async () => {
  f.supported = true;
  f.client = {
    getConnectionState: () => f.state,
    supportsRunLiveness: () => f.supported,
    onRunLivenessReminder: (fn: (event: RunLivenessReminder) => void) => {
      f.listener = fn;
      return () => {
        f.listener = null;
      };
    },
  };
  f.state = { status: "connected" };
  f.snapshot = {
    client: f.client,
    connectionStatus: "online",
    clientGeneration: 1,
    connectionEpoch: 1,
    activeConnectionId: "one",
  };
  const view = render(<RunLivenessNotificationConsumer serverId="host" />);
  act(() =>
    f.listener?.({ id: "foreign", agentId: "a", liveness: { ...f.run, runId: "foreign" } }),
  );
  expect(f.present).not.toHaveBeenCalled();
  view.unmount();
  f.supported = false;
  render(<RunLivenessNotificationConsumer serverId="host" />);
  expect(f.listener).toBeNull();
  f.supported = true;
});
