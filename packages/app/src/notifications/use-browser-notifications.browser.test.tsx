import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { DEFAULT_CLIENT_SETTINGS } from "@/hooks/use-settings/storage";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { collectAllPanes, useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { browserSessionKey, getBrowserNotificationCenter } from "./browser-center";
import { useBrowserNotifications } from "./use-browser-notifications";

const fixture = vi.hoisted(() => ({ settings: {} }));
vi.mock("@/hooks/use-settings", () => ({ useAppSettings: () => fixture }));

let root: Root;
let container: HTMLDivElement;
const center = getBrowserNotificationCenter();
const workspaceKey = "notification-host:workspace-one";
const key = (id: string) => browserSessionKey("notification-host", "agent", id);
function Probe({ pathname }: { pathname: string }) {
  useBrowserNotifications(pathname);
  return null;
}
function record(id: string) {
  center.record({
    eventId: crypto.randomUUID(),
    sessionKey: key(id),
    at: Date.now(),
    reason: "finished",
  });
}
function open(id: string, intent: "reveal" | "background" = "reveal") {
  return useWorkspaceLayoutStore
    .getState()
    .openTab({ workspaceKey, target: { kind: "agent", agentId: id }, intent });
}
function agent(id: string, archivedAt: Date | null): Agent {
  return {
    serverId: "notification-host",
    id,
    archivedAt,
    provider: "codex",
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: new Date(0),
    updatedAt: new Date(0),
    lastUserMessageAt: null,
    lastActivityAt: new Date(0),
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: false,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: null,
    cwd: "/repo",
    model: null,
    parentAgentId: null,
    labels: {},
  };
}

beforeEach(async () => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  fixture.settings = { ...DEFAULT_CLIENT_SETTINGS };
  localStorage.clear();
  center.stop();
  center.pruneSessions("notification-host/", new Set());
  useSessionStore.setState({ sessions: {} });
  useWorkspaceLayoutStore.setState({
    layoutByWorkspace: {},
    sheetsByWorkspace: {},
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const focus = document.createElement("button");
  container.append(focus);
  await userEvent.click(focus);
  // Focus the test iframe with an actual browser click, not a mocked hasFocus.
  expect(document.hasFocus()).toBe(true);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  center.stop();
  useSessionStore.setState({ sessions: {} });
  useWorkspaceLayoutStore.setState({
    layoutByWorkspace: {},
    sheetsByWorkspace: {},
  });
  vi.unstubAllGlobals();
});

it("tracks selected workspace tabs at the root, clears reads on navigation and uses live preferences", () => {
  act(() => root.render(<Probe pathname="/settings" />));
  open("one");
  record("one");
  record("two");
  expect(Object.keys(center.getSnapshot()).sort()).toEqual([key("one"), key("two")]);
  act(() => root.render(<Probe pathname="/h/notification-host/workspace/workspace-one" />));
  expect(Object.keys(center.getSnapshot())).toEqual([key("two")]);
  act(() => open("two"));
  expect(center.getSnapshot()).toEqual({});
  record("two");
  expect(center.getSnapshot()).toEqual({});
  fixture.settings = {
    ...DEFAULT_CLIENT_SETTINGS,
    notifications: { ...DEFAULT_CLIENT_SETTINGS.notifications, enabled: false },
  };
  act(() => root.render(<Probe pathname="/settings" />));
  record("muted");
  expect(center.getSnapshot()).toEqual({});
  expect(center.decision({ eventId: "muted", sessionKey: key("muted"), at: 123 })).toMatchObject({
    popup: false,
    sound: false,
    markUnread: false,
  });
  act(() => root.unmount());
  root = createRoot(container);
  const before = center.getSnapshot();
  open("one");
  expect(center.getSnapshot()).toBe(before);
});

it("prunes archived agents only after hydration and honors top compact sheets and visible split panes", () => {
  act(() => root.render(<Probe pathname="/settings" />));
  record("archived");
  record("active");
  useSessionStore.getState().initializeSession("notification-host", null);
  expect(Object.keys(center.getSnapshot())).toHaveLength(2);
  useSessionStore.getState().setAgents(
    "notification-host",
    new Map([
      ["archived", agent("archived", new Date())],
      ["active", agent("active", null)],
    ]),
  );
  expect(Object.keys(center.getSnapshot())).toHaveLength(2);
  useSessionStore.getState().setHasHydratedAgents("notification-host", true);
  expect(Object.keys(center.getSnapshot())).toEqual([key("active")]);
  open("active");
  const terminal = {
    tabId: "terminal-tab",
    target: { kind: "terminal" as const, terminalId: "term" },
    createdAt: 0,
  };
  const pane = collectAllPanes(
    useWorkspaceLayoutStore.getState().layoutByWorkspace[workspaceKey].root,
  )[0];
  const terminalTabId = useWorkspaceLayoutStore.getState().openTab({
    workspaceKey,
    target: terminal.target,
    intent: "background",
    asTab: true,
  });
  if (!terminalTabId) throw new Error("No terminal tab");
  useWorkspaceLayoutStore.getState().splitPane(workspaceKey, {
    tabId: terminalTabId,
    targetPaneId: pane.id,
    position: "right",
  });
  act(() => root.render(<Probe pathname="/h/notification-host/workspace/workspace-one" />));
  record("active");
  const terminalEvent = {
    eventId: "terminal",
    sessionKey: browserSessionKey("notification-host", "terminal", "term"),
    at: Date.now(),
  };
  center.record(terminalEvent);
  expect(center.getSnapshot()).toEqual({});
  useWorkspaceLayoutStore.setState({
    sheetsByWorkspace: {
      [workspaceKey]: [{ tab: terminal, parentTabId: null, policy: { openAsTab: true } }],
    },
  });
  record("active");
  center.record({
    ...terminalEvent,
    eventId: "terminal-later",
    at: Date.now() + 1,
  });
  expect(Object.keys(center.getSnapshot())).toEqual([key("active")]);
});
