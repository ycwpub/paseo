// @vitest-environment jsdom
import React from "react";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { TurnFooter } from "../turn-footer";
import type { StreamStrategy } from "../strategy";
import type { RecoveryAction, RecoveryModel, RecoveryRestoration } from "@getpaseo/client";

interface TestReceipt {
  action: RecoveryAction | null;
  operationId?: string;
  restoration?: RecoveryRestoration | null;
}
interface ReadOptions {
  signal: AbortSignal;
  timeout?: number;
  timeoutMs?: number;
}
type ReceiptRpc = (agentId: string, actionId: string, options: ReadOptions) => Promise<TestReceipt>;
interface TestCatalog {
  models: RecoveryModel[];
  policy: RecoveryAction["policy"];
}
interface TestClient {
  getConnectionState(): { status: string };
  listAgentRecoveryActions: Mock<
    (id: string, options: ReadOptions) => Promise<{ actions: RecoveryAction[] }>
  >;
  getAgentRecoveryModels: Mock<(id: string, options: ReadOptions) => Promise<TestCatalog>>;
  confirmAgentRecoveryAction: Mock<ReceiptRpc>;
  getAgentRecoveryAction: Mock<ReceiptRpc>;
  waitForAgentRecoveryAction: Mock<ReceiptRpc>;
  reconcileAgentRecoveryAction: Mock<ReceiptRpc>;
}
interface TestSnapshot {
  client: TestClient;
  connectionStatus: string;
  clientGeneration: number;
  connectionEpoch: number;
  activeConnectionId: string;
}

const runtime = vi.hoisted(() => ({
  active: true,
  supported: true,
  pending: true,
  snapshot: {} as TestSnapshot,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeSnapshot: (id: string) => (id === "host" ? runtime.snapshot : null),
  getHostRuntimeStore: () => ({
    getSnapshot: (id: string) => (id === "host" ? runtime.snapshot : null),
  }),
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => runtime.supported }));
vi.mock("@/components/retained-panel", () => ({
  useRetainedPanelActive: () => runtime.active,
}));
vi.mock("../wait-state/agent-wait-indicator", () => ({
  usePendingAgentStartWait: () => runtime.pending,
  AgentWaitIndicator: () => <span data-testid="original-wait">Provider wait</span>,
}));
vi.mock("@/components/message", () => ({
  AssistantTurnFooter: () => null,
  LiveElapsed: () => null,
  STREAM_METADATA_FONT_SIZE: 12,
}));
vi.mock("@/components/assistant-fork-menu", () => ({ AssistantForkMenu: () => null }));
vi.mock("@/components/synced-loader", () => ({ SyncedLoader: () => null }));
vi.mock("../turn-changes", () => ({ TurnChanges: () => null }));

const policy = { modelId: "original", source: "config" as const, revision: 1 };
const actions: RecoveryAction[] = ["wait", "once", "fixed"].map((kind) => ({
  actionId: `issued-${kind}`,
  agentId: "agent",
  runtimeGeneration: "generation",
  turnId: "turn",
  pendingToken: "pending",
  requestVersion: "version",
  kind: kind as RecoveryAction["kind"],
  modelId: kind === "wait" ? null : "alternate",
  policy,
  expiresAt: Date.now() + 600_000,
  status: "offered",
}));
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
let client: TestClient;
const props = {
  isRunning: false,
  inFlightTurnStartedAt: null,
  host: null,
  strategy: {} as StreamStrategy,
  supportsTimelineCursor: false,
  waitSource: { serverId: "host", agentId: "agent" },
};
// Force the memoized footer to see mocked runtime changes, including same-client reconnects.
function freshWaitSource(change?: string) {
  return {
    serverId: change === "host" ? "other" : "host",
    agentId: change === "agent" ? "other" : "agent",
  };
}
beforeEach(() => {
  runtime.active = runtime.supported = runtime.pending = true;
  const state = { status: "connected" };
  client = {
    getConnectionState: () => state,
    listAgentRecoveryActions: vi.fn(async () => ({ actions })),
    getAgentRecoveryModels: vi.fn(async () => ({
      models: [{ provider: "claude", id: "alternate", label: "Catalog Alternate" }],
      policy,
    })),
    confirmAgentRecoveryAction: vi.fn<ReceiptRpc>(async () => ({
      action: { ...actions[1], status: "intent" },
      operationId: "issued-once",
      restoration: null,
    })),
    getAgentRecoveryAction: vi.fn<ReceiptRpc>(async () => ({
      action: { ...actions[1], status: "unknown" },
      operationId: "issued-once",
      restoration: null,
    })),
    waitForAgentRecoveryAction: vi.fn<ReceiptRpc>(async () => ({
      action: { ...actions[1], status: "unknown" },
      operationId: "issued-once",
      restoration: null,
    })),
    reconcileAgentRecoveryAction: vi.fn<ReceiptRpc>(async () => ({
      action: { ...actions[1], status: "accepted", nativeTurnId: "native" },
      operationId: "issued-once",
      restoration: { status: "pending" },
    })),
  };
  runtime.snapshot = {
    client,
    connectionStatus: "online",
    clientGeneration: 1,
    connectionEpoch: 1,
    activeConnectionId: "connection",
  };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function choices(view: ReturnType<typeof render>) {
  await waitFor(() => expect(view.getByText("一次性换模型")).toBeTruthy());
}
describe("mounted current-run recovery footer", () => {
  it("can read offers under React StrictMode without auto-confirming", async () => {
    const view = render(
      <React.StrictMode>
        <TurnFooter {...props} />
      </React.StrictMode>,
    );
    await choices(view);
    expect(client.confirmAgentRecoveryAction).not.toHaveBeenCalled();
    const directory = process.env.PASEO_R2D_APP_EVIDENCE_DIR;
    if (directory) {
      mkdirSync(directory, { recursive: true });
      writeFileSync(path.join(directory, "mounted-pending-footer.html"), view.container.innerHTML, {
        flag: "wx",
      });
    }
  });
  it("offers all three explicit catalog-backed choices in the first pending footer", async () => {
    const view = render(<TurnFooter {...props} />);
    await choices(view);
    expect(view.getByText("继续等待")).toBeTruthy();
    expect(view.getByText("固定模型")).toBeTruthy();
    expect(view.getAllByText(/Catalog Alternate/)).toHaveLength(2);
    expect(view.getAllByText(/config/)).toHaveLength(3);
    expect(view.getByTestId("original-wait")).toBeTruthy();
    expect(client.confirmAgentRecoveryAction).not.toHaveBeenCalled();
  });
  it.each(["wait", "once", "fixed"])("confirms %s only by the exact issued ID", async (kind) => {
    const view = render(<TurnFooter {...props} />);
    await choices(view);
    fireEvent.click(
      view.getByText({ wait: "继续等待", once: "一次性换模型", fixed: "固定模型" }[kind]!),
    );
    expect(client.confirmAgentRecoveryAction).not.toHaveBeenCalled();
    const confirm = view.getByText("确认恢复操作");
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(client.confirmAgentRecoveryAction).toHaveBeenCalledTimes(1));
    expect(client.confirmAgentRecoveryAction.mock.calls[0].slice(0, 2)).toEqual([
      "agent",
      `issued-${kind}`,
    ]);
  });
  it("keeps a lost confirm reply read-only, reconciles the same ID and separates restoration", async () => {
    client.confirmAgentRecoveryAction.mockRejectedValueOnce(new Error("PRIVATE prompt actor"));
    const view = render(<TurnFooter {...props} />);
    await choices(view);
    fireEvent.click(view.getByText("一次性换模型"));
    fireEvent.click(view.getByText("确认恢复操作"));
    await waitFor(() => expect(view.getByText("手动核对")).toBeTruthy());
    expect(view.container.textContent).not.toContain("PRIVATE");
    fireEvent.click(view.getByText("手动核对"));
    await waitFor(() => expect(view.getByText(/原生已接受/)).toBeTruthy());
    expect(view.getByText(/恢复待确认/)).toBeTruthy();
    expect(client.reconcileAgentRecoveryAction.mock.calls[0].slice(0, 2)).toEqual([
      "agent",
      "issued-once",
    ]);
    expect(client.confirmAgentRecoveryAction).toHaveBeenCalledTimes(1);
    const directory = process.env.PASEO_R2D_APP_EVIDENCE_DIR;
    if (directory) {
      mkdirSync(directory, { recursive: true });
      writeFileSync(
        path.join(directory, "mounted-reconciled-receipt.html"),
        view.container.innerHTML,
        { flag: "wx" },
      );
      writeFileSync(
        path.join(directory, "same-action-observation.json"),
        JSON.stringify(
          {
            confirms: client.confirmAgentRecoveryAction.mock.calls.map((call) => call.slice(0, 2)),
            reconciliations: client.reconcileAgentRecoveryAction.mock.calls.map((call) =>
              call.slice(0, 2),
            ),
          },
          null,
          2,
        ),
        { flag: "wx" },
      );
    }
  });
  it("does not infer actions from silence or an absent capability", async () => {
    runtime.supported = false;
    const view = render(<TurnFooter {...props} />);
    expect(view.getByTestId("original-wait")).toBeTruthy();
    expect(client.listAgentRecoveryActions).not.toHaveBeenCalled();
    runtime.supported = true;
    client.listAgentRecoveryActions.mockResolvedValue({ actions: [] });
    const waitSource = freshWaitSource();
    view.rerender(<TurnFooter {...props} waitSource={waitSource} />);
    await waitFor(() => expect(client.listAgentRecoveryActions).toHaveBeenCalled());
    expect(view.queryByText("确认恢复操作")).toBeNull();
  });
  it.each(["inactive", "reconnect", "agent", "host", "unmount"])(
    "aborts and discards delayed reads after %s",
    async (change) => {
      const read = deferred<{ actions: RecoveryAction[] }>();
      client.listAgentRecoveryActions.mockReturnValueOnce(read.promise);
      const view = render(<TurnFooter {...props} />);
      await waitFor(() => expect(client.listAgentRecoveryActions).toHaveBeenCalledTimes(1));
      const signal = client.listAgentRecoveryActions.mock.calls[0][1].signal as AbortSignal;
      if (change === "inactive") runtime.active = false;
      if (change === "reconnect") {
        client.listAgentRecoveryActions.mockResolvedValue({ actions: [] });
        runtime.snapshot = { ...runtime.snapshot, connectionEpoch: 2 };
      }
      if (change === "unmount") view.unmount();
      else {
        const waitSource = freshWaitSource(change);
        view.rerender(<TurnFooter {...props} waitSource={waitSource} />);
      }
      await act(async () => {
        read.resolve({ actions });
      });
      expect(signal.aborted).toBe(true);
      expect(view.queryByText("一次性换模型")).toBeNull();
    },
  );
  it("retains same-client attempted identity across reconnect without confirming again", async () => {
    client.confirmAgentRecoveryAction.mockRejectedValueOnce(new Error("lost"));
    const view = render(<TurnFooter {...props} />);
    await choices(view);
    fireEvent.click(view.getByText("一次性换模型"));
    fireEvent.click(view.getByText("确认恢复操作"));
    await waitFor(() => expect(view.getByText("手动核对")).toBeTruthy());
    runtime.snapshot = { ...runtime.snapshot, connectionEpoch: 2 };
    const waitSource = freshWaitSource();
    view.rerender(<TurnFooter {...props} waitSource={waitSource} />);
    await waitFor(() => expect(client.getAgentRecoveryAction).toHaveBeenCalled());
    expect(client.confirmAgentRecoveryAction).toHaveBeenCalledTimes(1);
    expect(view.getByText("手动核对")).toBeTruthy();
  });
  it.each(["intent", "waiting", "accepted", "expired", "unknown", "error"] as const)(
    "renders authoritative %s without treating local completion as acceptance",
    async (status) => {
      const receipt = {
        action: {
          ...actions[1],
          status,
          ...(status === "accepted" ? { nativeTurnId: "native" } : {}),
        },
        restoration: { status: "failed" as const },
        operationId: "issued-once",
      };
      client.confirmAgentRecoveryAction.mockResolvedValueOnce(receipt);
      const view = render(<TurnFooter {...props} />);
      await choices(view);
      fireEvent.click(view.getByText("一次性换模型"));
      fireEvent.click(view.getByText("确认恢复操作"));
      await waitFor(() => expect(view.getByText("原模型恢复失败")).toBeTruthy());
      const text = view.container.textContent!;
      expect(text.includes("原生已接受")).toBe(status === "accepted");
      expect(text).not.toContain("原模型已恢复");
    },
  );
  it.each(["pending", "restored", "failed", "lost"] as const)(
    "keeps restoration %s independent across the completed-footer transition",
    async (status) => {
      client.confirmAgentRecoveryAction.mockResolvedValueOnce({
        action: { ...actions[1], status: "accepted", nativeTurnId: "native" },
        restoration: { status },
        operationId: "issued-once",
      });
      client.getAgentRecoveryAction.mockResolvedValue({
        action: { ...actions[1], status: "accepted", nativeTurnId: "native" },
        restoration: { status },
        operationId: "issued-once",
      });
      client.waitForAgentRecoveryAction.mockResolvedValue({
        action: { ...actions[1], status: "accepted", nativeTurnId: "native" },
        restoration: { status },
        operationId: "issued-once",
      });
      const view = render(<TurnFooter {...props} />);
      await choices(view);
      fireEvent.click(view.getByText("一次性换模型"));
      fireEvent.click(view.getByText("确认恢复操作"));
      await waitFor(() => expect(view.getByText(/原生已接受/)).toBeTruthy());
      runtime.pending = false;
      const waitSource = freshWaitSource();
      view.rerender(<TurnFooter {...props} waitSource={waitSource} />);
      const labels = {
        pending: "恢复待确认",
        restored: "原模型已恢复",
        failed: "原模型恢复失败",
        lost: "恢复所有权已失效",
      };
      await waitFor(() => expect(view.getByText(labels[status])).toBeTruthy());
      expect(view.queryByTestId("turn-working-indicator")).toBeNull();
      expect(view.queryByText("确认恢复操作")).toBeNull();
    },
  );
  it.each(["inactive", "reconnect", "agent", "host", "unmount"])(
    "does not display a delayed confirm after %s and retains ambiguity without replay",
    async (change) => {
      const reply = deferred<TestReceipt>();
      client.confirmAgentRecoveryAction.mockReturnValueOnce(reply.promise);
      const view = render(<TurnFooter {...props} />);
      await choices(view);
      fireEvent.click(view.getByText("一次性换模型"));
      fireEvent.click(view.getByText("确认恢复操作"));
      const signal = client.confirmAgentRecoveryAction.mock.calls[0][2].signal as AbortSignal;
      if (change === "inactive") runtime.active = false;
      if (change === "reconnect") runtime.snapshot = { ...runtime.snapshot, connectionEpoch: 2 };
      if (change === "unmount") view.unmount();
      else {
        const waitSource = freshWaitSource(change);
        view.rerender(<TurnFooter {...props} waitSource={waitSource} />);
      }
      await act(async () => {
        reply.resolve({
          action: { ...actions[1], status: "accepted", nativeTurnId: "native" },
          restoration: { status: "restored" },
        });
      });
      expect(signal.aborted).toBe(true);
      expect(view.queryByText("原模型已恢复")).toBeNull();
      expect(client.confirmAgentRecoveryAction).toHaveBeenCalledTimes(1);
    },
  );
  it("offers a new host-issued request after a previous terminal receipt without reusing it", async () => {
    client.confirmAgentRecoveryAction.mockResolvedValueOnce({
      action: { ...actions[1], status: "accepted", nativeTurnId: "native" },
      restoration: { status: "restored" },
    });
    const view = render(<TurnFooter {...props} />);
    await choices(view);
    fireEvent.click(view.getByText("一次性换模型"));
    fireEvent.click(view.getByText("确认恢复操作"));
    await waitFor(() => expect(view.getByText("原模型已恢复")).toBeTruthy());
    client.getAgentRecoveryAction.mockResolvedValue({
      action: { ...actions[1], status: "accepted", nativeTurnId: "native" },
      restoration: { status: "restored" },
    });
    client.listAgentRecoveryActions.mockResolvedValue({
      actions: actions.map((action) => ({
        ...action,
        actionId: `next-${action.kind}`,
        requestVersion: "next",
      })),
    });
    runtime.snapshot = { ...runtime.snapshot, connectionEpoch: 2 };
    const waitSource = freshWaitSource();
    view.rerender(<TurnFooter {...props} waitSource={waitSource} />);
    await choices(view);
    fireEvent.click(view.getByText("固定模型"));
    fireEvent.click(view.getByText("确认恢复操作"));
    expect(client.confirmAgentRecoveryAction.mock.calls[1].slice(0, 2)).toEqual([
      "agent",
      "next-fixed",
    ]);
  });
  it.each(["generation", "connectionId", "offline", "client", "state"] as const)(
    "invalidates every host-runtime %s fence before a delayed catalog can appear",
    async (change) => {
      const catalog = deferred<TestCatalog>();
      client.getAgentRecoveryModels.mockReturnValueOnce(catalog.promise);
      const view = render(<TurnFooter {...props} />);
      await waitFor(() => expect(client.getAgentRecoveryModels).toHaveBeenCalled());
      const signal = client.getAgentRecoveryModels.mock.calls[0][1].signal as AbortSignal;
      if (change === "generation") runtime.snapshot = { ...runtime.snapshot, clientGeneration: 2 };
      if (change === "connectionId")
        runtime.snapshot = { ...runtime.snapshot, activeConnectionId: "new" };
      if (change === "offline")
        runtime.snapshot = { ...runtime.snapshot, connectionStatus: "offline" };
      if (change === "client")
        runtime.snapshot = {
          ...runtime.snapshot,
          client: { ...client, listAgentRecoveryActions: vi.fn(async () => ({ actions: [] })) },
        };
      if (change === "state") {
        const newState = { status: "connected" };
        client.getConnectionState = () => newState;
      }
      client.listAgentRecoveryActions.mockResolvedValue({ actions: [] });
      const waitSource = freshWaitSource();
      view.rerender(<TurnFooter {...props} waitSource={waitSource} />);
      await act(async () => {
        catalog.resolve({
          models: [{ provider: "claude", id: "alternate", label: "OLD CATALOG" }],
          policy,
        });
      });
      expect(signal.aborted).toBe(true);
      expect(view.queryByText(/OLD CATALOG/)).toBeNull();
      expect(client.confirmAgentRecoveryAction).not.toHaveBeenCalled();
    },
  );
  it.each(["expired", "foreign", "completed"])("does not expose %s offers", async (reason) => {
    client.listAgentRecoveryActions.mockResolvedValue({
      actions: actions.map((action) => ({
        ...action,
        ...(reason === "expired" ? { expiresAt: 1 } : {}),
        ...(reason === "foreign" ? { agentId: "foreign" } : {}),
      })),
    });
    if (reason === "completed") runtime.pending = false;
    const view = render(<TurnFooter {...props} />);
    if (reason !== "completed")
      await waitFor(() => expect(client.getAgentRecoveryModels).toHaveBeenCalled());
    expect(view.queryByText("一次性换模型")).toBeNull();
    expect(client.confirmAgentRecoveryAction).not.toHaveBeenCalled();
  });
  it("aborts an actual bounded receipt wait when a retained panel becomes inactive", async () => {
    client.getAgentRecoveryAction.mockResolvedValue({
      action: { ...actions[1], status: "intent" },
      restoration: null,
    });
    client.listAgentRecoveryActions
      .mockResolvedValueOnce({ actions })
      .mockResolvedValue({ actions: [] });
    const observed = deferred<TestReceipt>();
    client.waitForAgentRecoveryAction.mockReturnValueOnce(observed.promise);
    const view = render(<TurnFooter {...props} />);
    await choices(view);
    fireEvent.click(view.getByText("一次性换模型"));
    fireEvent.click(view.getByText("确认恢复操作"));
    await waitFor(() => expect(client.waitForAgentRecoveryAction).toHaveBeenCalled(), {
      timeout: 2500,
    });
    const options = client.waitForAgentRecoveryAction.mock.calls[0][2];
    expect(options.timeoutMs).toBe(1000);
    runtime.active = false;
    const waitSource = freshWaitSource();
    view.rerender(<TurnFooter {...props} waitSource={waitSource} />);
    await act(async () => {
      observed.resolve({
        action: { ...actions[1], status: "accepted", nativeTurnId: "native" },
        restoration: { status: "restored" },
      });
    });
    expect(options.signal.aborted).toBe(true);
    expect(view.queryByText("原模型已恢复")).toBeNull();
    expect(client.confirmAgentRecoveryAction).toHaveBeenCalledTimes(1);
  });
  it("selects a second actual catalog model without changing the offered action identity", async () => {
    client.listAgentRecoveryActions.mockResolvedValue({
      actions: [...actions, { ...actions[1], actionId: "issued-second", modelId: "second" }],
    });
    client.getAgentRecoveryModels.mockResolvedValue({
      models: [
        { provider: "claude", id: "alternate", label: "Catalog Alternate" },
        { provider: "claude", id: "second", label: "Second Catalog Model" },
      ],
      policy,
    });
    const view = render(<TurnFooter {...props} />);
    await choices(view);
    fireEvent.click(view.getByText(/Second Catalog Model/));
    expect(view.getByText(/永久配置不变/)).toBeTruthy();
    fireEvent.click(view.getByText("确认恢复操作"));
    expect(client.confirmAgentRecoveryAction.mock.calls[0].slice(0, 2)).toEqual([
      "agent",
      "issued-second",
    ]);
  });
});
