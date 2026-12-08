// @vitest-environment jsdom
import React, { useSyncExternalStore } from "react";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecoveryAction, RecoveryModel } from "@getpaseo/client";
import type { AgentWaitState } from "@getpaseo/protocol/messages";
import { TurnFooter, CompletedTurnFooterRow } from "../turn-footer";
import type { StreamStrategy } from "../strategy";

interface TestAgent {
  status: string;
  waitState: AgentWaitState | null;
}
interface TestStore {
  sessions: Record<
    string,
    {
      serverInfo: {
        features: { agentWaitState: boolean; runLiveness: boolean; confirmedRecovery: boolean };
      };
      agents: Map<string, TestAgent>;
    }
  >;
}
interface ReadOptions {
  signal: AbortSignal;
  timeout?: number;
}
const runtime = vi.hoisted(() => ({
  active: true,
  snapshot: null as ReturnType<typeof snapshotFor> | null,
  store: { sessions: {} } as TestStore,
  listeners: new Set<() => void>(),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (selector: (store: TestStore) => unknown) => {
    const store = useSyncExternalStore(
      (listener) => {
        runtime.listeners.add(listener);
        return () => runtime.listeners.delete(listener);
      },
      () => runtime.store,
    );
    return selector(store);
  },
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeSnapshot: (id: string) => (id === "host" ? runtime.snapshot : null),
  getHostRuntimeStore: () => ({
    getSnapshot: (id: string) => (id === "host" ? runtime.snapshot : null),
  }),
  useHostRuntimeIsConnected: () => runtime.snapshot?.connectionStatus === "online",
}));
vi.mock("@/components/retained-panel", () => ({
  useRetainedPanelActive: () => runtime.active,
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/components/message", () => ({
  AssistantTurnFooter: () => <span data-testid="original-completed-footer" />,
  LiveElapsed: () => null,
  STREAM_METADATA_FONT_SIZE: 12,
}));
vi.mock("@/components/assistant-fork-menu", () => ({
  AssistantForkMenu: () => <span data-testid="original-fork-menu" />,
}));
vi.mock("@/components/synced-loader", () => ({ SyncedLoader: () => null }));
vi.mock("../turn-changes", () => ({ TurnChanges: () => null }));

// Public payload from the immutable actual-Manager observation, reused only at its
// controlled issuance clock. It is expired in wall time, not a live server offer.
const agentId = "331783e1-a0d9-409f-aae9-3fb5879009a3";
const expiresAt = 1796300083607;
const issuedAt = expiresAt - 10 * 60_000;
const policy = { modelId: "original", source: "config" as const, revision: 0 };
const actionBase = {
  agentId,
  runtimeGeneration: "6ea72b73-d294-41fd-a708-78c0c11030cd",
  turnId: "native-1",
  requestVersion: "a03b67dd-f1cb-4753-9811-c5ce3582e02e",
  pendingToken: "4c5cab82-64bc-4b47-9486-4139f93be6c4",
  policy,
  expiresAt,
  status: "offered" as const,
};
const runningOffers: RecoveryAction[] = [
  {
    ...actionBase,
    kind: "wait",
    modelId: null,
    actionId: "41a3723f-df12-4526-bf37-f35313370063",
  },
  {
    ...actionBase,
    kind: "once",
    modelId: "alternate",
    actionId: "a62bb837-0170-426b-9b4a-1a60a36d0c80",
  },
  {
    ...actionBase,
    kind: "fixed",
    modelId: "alternate",
    actionId: "9097dc67-929d-4fc9-b75b-a43636017dba",
  },
];
const failedOffers = runningOffers.filter((action) => action.kind !== "wait");
const models: RecoveryModel[] = [
  { provider: "codex", id: "original", label: "original" },
  { provider: "codex", id: "alternate", label: "alternate" },
];
const observationPath = process.env.PASEO_FAILED_FOOTER_MANAGER_OBSERVATION;
if (observationPath) {
  const observed = JSON.parse(readFileSync(observationPath, "utf8"));
  expect(observed.runningOffers).toEqual(runningOffers);
  expect(observed.failedOffers).toEqual(failedOffers);
  expect(observed.models).toEqual(models);
  expect(observed.lifecycle).toBe("error");
  expect(observed.waitState).toBeNull();
  expect(observed.activeTurnId).toBeNull();
}

let offered: RecoveryAction[];
function createClient() {
  const state = { status: "connected" };
  const receipt = (id: string) => {
    const action = failedOffers.find((item) => item.actionId === id);
    if (!action) throw new Error("Not a server-issued failed action");
    return {
      action: { ...action, status: "accepted" as const, nativeTurnId: "controlled-native" },
      operationId: id,
      restoration: action.kind === "once" ? { status: "pending" as const } : null,
    };
  };
  return {
    getConnectionState: () => state,
    listAgentRecoveryActions: vi.fn(async (_id: string, _options: ReadOptions) => ({
      actions: offered,
    })),
    getAgentRecoveryModels: vi.fn(async (_id: string, _options: ReadOptions) => ({
      models,
      policy,
    })),
    confirmAgentRecoveryAction: vi.fn(async (_agent: string, id: string, _options: ReadOptions) =>
      receipt(id),
    ),
    getAgentRecoveryAction: vi.fn(async (_agent: string, id: string, _options: ReadOptions) =>
      receipt(id),
    ),
    waitForAgentRecoveryAction: vi.fn(async (_agent: string, id: string, _options: ReadOptions) =>
      receipt(id),
    ),
    reconcileAgentRecoveryAction: vi.fn(async (_agent: string, id: string, _options: ReadOptions) =>
      receipt(id),
    ),
    setAgentModel: vi.fn(),
    replaceAgentTurn: vi.fn(),
  };
}
function snapshotFor(client: ReturnType<typeof createClient>) {
  return {
    client,
    connectionStatus: "online",
    clientGeneration: 1,
    connectionEpoch: 1,
    activeConnectionId: "controlled-connection",
  };
}
let client: ReturnType<typeof createClient>;
let now: number;
const props = {
  isRunning: false,
  inFlightTurnStartedAt: null,
  host: null,
  strategy: {} as StreamStrategy,
  supportsTimelineCursor: false,
  waitSource: { serverId: "host", agentId },
};
const forkInFlight = () => {};
const inactiveWaitSource = { ...props.waitSource };
function publish(status: string, waitState: AgentWaitState | null = null) {
  runtime.store = {
    sessions: {
      host: {
        serverInfo: {
          features: { agentWaitState: true, runLiveness: true, confirmedRecovery: true },
        },
        agents: new Map(status === "deleted" ? [] : [[agentId, { status, waitState }]]),
      },
    },
  };
  for (const listener of runtime.listeners) listener();
}
beforeEach(() => {
  now = issuedAt;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  runtime.active = true;
  offered = failedOffers;
  client = createClient();
  runtime.snapshot = snapshotFor(client);
  publish("error");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
function save(name: string, view: ReturnType<typeof render>) {
  const directory = process.env.PASEO_FAILED_FOOTER_EVIDENCE_DIR;
  if (!directory) return;
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    path.join(directory, `${name}.json`),
    JSON.stringify(
      {
        clock: now,
        expiresAt,
        observationPath: observationPath ?? null,
        html: view.container.innerHTML,
        text: view.container.textContent,
        offerReads: client.listAgentRecoveryActions.mock.calls.length,
        confirms: client.confirmAgentRecoveryAction.mock.calls.map((call) => call.slice(0, 2)),
        reconciles: client.reconcileAgentRecoveryAction.mock.calls.map((call) => call.slice(0, 2)),
        proofLimit:
          "Actual mounted TurnFooter, pending-wait hook and recovery binding; controlled client and reactive replica, immutable Manager-issued public payload under pinned historical clock. No live WS, native effects or installed GUI.",
      },
      null,
      2,
    ) + "\n",
    { flag: "wx" },
  );
}
function noFailedWait(view: ReturnType<typeof render>) {
  expect(view.queryByTestId("turn-working-indicator")).toBeNull();
  expect(view.queryByTestId("agent-wait-reason")).toBeNull();
  expect(view.queryByText("继续等待")).toBeNull();
}
async function awaitFailedChoices(view: ReturnType<typeof render>, name: string) {
  try {
    await waitFor(() => {
      expect(view.queryByText("一次性换模型")).toBeTruthy();
      expect(view.queryByText("固定模型")).toBeTruthy();
    });
  } finally {
    save(name, view);
  }
  expect(client.listAgentRecoveryActions).toHaveBeenCalled();
  expect(client.getAgentRecoveryModels).toHaveBeenCalled();
  noFailedWait(view);
  expect(client.confirmAgentRecoveryAction).not.toHaveBeenCalled();
}
describe("actual bottom footer owned failed-terminal recovery", () => {
  it.each(["once", "fixed"] as const)(
    "initial failed mount explicitly confirms the exact issued %s without wait or auto effects",
    async (kind) => {
      const view = render(<TurnFooter {...props} />);
      await awaitFailedChoices(view, `initial-${kind}-choices`);
      expect(view.getAllByText(/alternate \(alternate\).*原配置：original.*config/)).toHaveLength(
        2,
      );
      fireEvent.click(view.getByText(kind === "once" ? "一次性换模型" : "固定模型"));
      expect(client.confirmAgentRecoveryAction).not.toHaveBeenCalled();
      expect(view.getByText(kind === "once" ? /永久配置不变/ : /持久保存/)).toBeTruthy();
      const confirm = view.getByText("确认恢复操作");
      fireEvent.click(confirm);
      fireEvent.click(confirm);
      await waitFor(() => expect(view.getByText("原生已接受")).toBeTruthy());
      const action = failedOffers.find((item) => item.kind === kind)!;
      expect(client.confirmAgentRecoveryAction).toHaveBeenCalledTimes(1);
      expect(client.confirmAgentRecoveryAction.mock.calls[0].slice(0, 2)).toEqual([
        agentId,
        action.actionId,
      ]);
      expect(client.setAgentModel).not.toHaveBeenCalled();
      expect(client.replaceAgentTurn).not.toHaveBeenCalled();
      expect(view.queryByText("原模型已恢复")).toBeNull();
      if (kind === "once") expect(view.getByText("恢复待确认")).toBeTruthy();
      noFailedWait(view);
      save(`initial-${kind}-receipt`, view);
    },
  );
  it.each(["once", "fixed"] as const)(
    "running to failed refreshes issued choices before explicitly confirming %s",
    async (kind) => {
      offered = runningOffers;
      publish("running", {
        reason: "provider",
        subtype: "capacity",
        since: new Date(now).toISOString(),
      });
      const view = render(<TurnFooter {...props} isRunning onForkInFlightTurn={forkInFlight} />);
      await waitFor(() => expect(view.queryByText("继续等待")).toBeTruthy());
      expect(view.getByTestId("agent-wait-reason")).toBeTruthy();
      expect(view.getByTestId("original-fork-menu")).toBeTruthy();
      offered = failedOffers;
      await act(async () => {
        publish("error");
        view.rerender(<TurnFooter {...props} />);
      });
      // This boundary must discard the running offer set, not wait for polling.
      noFailedWait(view);
      await awaitFailedChoices(view, `transition-${kind}-choices`);
      expect(client.listAgentRecoveryActions).toHaveBeenCalledTimes(2);
      fireEvent.click(view.getByText(kind === "once" ? "一次性换模型" : "固定模型"));
      fireEvent.click(view.getByText("确认恢复操作"));
      await waitFor(() => expect(view.getByText("原生已接受")).toBeTruthy());
      expect(client.confirmAgentRecoveryAction).toHaveBeenCalledTimes(1);
      expect(client.confirmAgentRecoveryAction.mock.calls[0].slice(0, 2)).toEqual([
        agentId,
        failedOffers.find((item) => item.kind === kind)!.actionId,
      ]);
      noFailedWait(view);
      save(`transition-${kind}-receipt`, view);
    },
  );
  it("preserves lost-reply identity and read-only reconcile after a failed mount", async () => {
    client.confirmAgentRecoveryAction.mockRejectedValueOnce(new Error("lost reply"));
    const view = render(<TurnFooter {...props} />);
    await awaitFailedChoices(view, "lost-reply-choices");
    fireEvent.click(view.getByText("一次性换模型"));
    fireEvent.click(view.getByText("确认恢复操作"));
    await waitFor(() => expect(view.queryByText("手动核对")).toBeTruthy());
    expect(view.queryByText("确认恢复操作")).toBeNull();
    fireEvent.click(view.getByText("手动核对"));
    await waitFor(() => expect(view.queryByText("恢复待确认")).toBeTruthy());
    expect(client.confirmAgentRecoveryAction).toHaveBeenCalledTimes(1);
    expect(client.reconcileAgentRecoveryAction.mock.calls[0].slice(0, 2)).toEqual([
      agentId,
      failedOffers[0].actionId,
    ]);
    noFailedWait(view);
    save("lost-reply-reconciled", view);
  });
  it.each(["completed", "canceled", "deleted"] as const)(
    "does not read or expose a fabricated offer for a %s bottom footer",
    async (status) => {
      publish(status === "deleted" ? status : "idle");
      const view = render(<TurnFooter {...props} />);
      await act(async () => {});
      expect(client.listAgentRecoveryActions).not.toHaveBeenCalled();
      expect(view.queryByTestId("agent-recovery")).toBeNull();
      noFailedWait(view);
    },
  );
  it.each(["ordinary-failure", "foreign", "expired", "non-offered", "uncataloged"] as const)(
    "a failed lifecycle alone cannot expose %s actions",
    async (reason) => {
      if (reason === "ordinary-failure") offered = [];
      if (reason === "foreign")
        offered = failedOffers.map((action) => ({ ...action, agentId: "other" }));
      if (reason === "expired") now = expiresAt;
      if (reason === "non-offered")
        offered = failedOffers.map((action) => ({ ...action, status: "expired" }));
      if (reason === "uncataloged")
        offered = failedOffers.map((action) => ({ ...action, modelId: "not-in-catalog" }));
      const view = render(<TurnFooter {...props} />);
      await act(async () => {});
      expect(client.listAgentRecoveryActions).toHaveBeenCalledTimes(1);
      if (reason !== "ordinary-failure")
        expect(client.getAgentRecoveryModels).toHaveBeenCalledTimes(1);
      expect(view.queryByText("确认恢复操作")).toBeNull();
      expect(client.confirmAgentRecoveryAction).not.toHaveBeenCalled();
      noFailedWait(view);
      save(`negative-${reason}`, view);
    },
  );
  it("rejects an actually expired selection at confirmation time", async () => {
    const view = render(<TurnFooter {...props} />);
    await awaitFailedChoices(view, "ttl-valid-choices");
    fireEvent.click(view.getByText("一次性换模型"));
    now = expiresAt;
    fireEvent.click(view.getByText("确认恢复操作"));
    await act(async () => {});
    expect(client.confirmAgentRecoveryAction).not.toHaveBeenCalled();
    noFailedWait(view);
    save("ttl-expired-confirm", view);
  });
  it("reacts to error lifecycle on unchanged memoized footer props", async () => {
    publish("idle");
    const view = render(<TurnFooter {...props} />);
    expect(client.listAgentRecoveryActions).not.toHaveBeenCalled();
    await act(async () => publish("error"));
    await awaitFailedChoices(view, "replica-error-choices");
  });
  it("discards a stale failed read after ownership loss", async () => {
    let resolve!: (value: { actions: RecoveryAction[] }) => void;
    client.listAgentRecoveryActions.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const view = render(<TurnFooter {...props} />);
    await act(async () => {});
    expect(client.listAgentRecoveryActions).toHaveBeenCalledTimes(1);
    const signal = client.listAgentRecoveryActions.mock.calls[0]?.[1].signal;
    runtime.active = false;
    view.rerender(<TurnFooter {...props} waitSource={inactiveWaitSource} />);
    await act(async () => resolve({ actions: failedOffers }));
    expect(signal?.aborted).toBe(true);
    expect(client.getAgentRecoveryModels).not.toHaveBeenCalled();
    expect(view.queryByText("一次性换模型")).toBeNull();
    expect(client.confirmAgentRecoveryAction).not.toHaveBeenCalled();
  });
  it("keeps absent capability and historical completed rows recovery-free", async () => {
    runtime.store.sessions.host.serverInfo.features.confirmedRecovery = false;
    const view = render(<TurnFooter {...props} />);
    await act(async () => {});
    expect(client.listAgentRecoveryActions).not.toHaveBeenCalled();
    expect(view.queryByTestId("agent-recovery")).toBeNull();
    view.rerender(
      <CompletedTurnFooterRow
        strategy={props.strategy}
        items={[]}
        startIndex={0}
        supportsTimelineCursor={false}
      />,
    );
    expect(view.getByTestId("original-completed-footer")).toBeTruthy();
    expect(client.listAgentRecoveryActions).not.toHaveBeenCalled();
  });
});
