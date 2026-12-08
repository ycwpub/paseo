// @vitest-environment jsdom
import React from "react";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecoveryAction, RecoveryRestoration } from "@getpaseo/client";
import { RecoveryEntry } from "./recovery-entry";

interface Receipt {
  action: RecoveryAction;
  operationId: string;
  restoration: RecoveryRestoration | null;
}
interface ReadOptions {
  signal: AbortSignal;
  timeout?: number;
  timeoutMs?: number;
}
type ReceiptRpc = (agentId: string, actionId: string, options: ReadOptions) => Promise<Receipt>;
const runtime = vi.hoisted(() => ({
  active: true,
  snapshot: {} as {
    client: ReturnType<typeof makeClient>;
    connectionStatus: string;
    clientGeneration: number;
    connectionEpoch: number;
    activeConnectionId: string;
  },
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeSnapshot: () => runtime.snapshot,
  getHostRuntimeStore: () => ({ getSnapshot: () => runtime.snapshot }),
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => true }));
vi.mock("@/components/retained-panel", () => ({ useRetainedPanelActive: () => runtime.active }));

const incomplete = "后续处理未完成，请手动核对；不会重复执行";
const restorationError = "恢复核验出现异常，请手动核对";
const privateError = "PRIVATE input options binding actor stack SECRET";
const restorationLabels = {
  pending: "恢复待确认",
  restored: "原模型已恢复",
  failed: "原模型恢复失败",
  lost: "恢复所有权已失效",
};
// Synthetic public payload only; no private Manager observation or native dispatch.
const publicOffer: RecoveryAction = {
  actionId: "public-fixed-action",
  agentId: "public-agent",
  runtimeGeneration: "public-generation",
  turnId: "native-1",
  pendingToken: "public-pending",
  requestVersion: "public-request",
  kind: "fixed",
  modelId: "alternate",
  policy: { modelId: "original", source: "config", revision: 0 },
  expiresAt: 2_000_000_600_000,
  status: "offered",
};
const publicFixture = {
  action: publicOffer,
  receipt: {
    ...publicOffer,
    status: "accepted" as const,
    nativeTurnId: "native-2",
    error: "Synthetic finalization failed",
  },
  restoration: null,
};
const fixtureSha256 = createHash("sha256").update(JSON.stringify(publicFixture)).digest("hex");
let fixture: { action: RecoveryAction; receipt: RecoveryAction; restoration: null };
let receipt: Receipt;
function makeClient() {
  const state = { status: "connected" };
  return {
    getConnectionState: () => state,
    listAgentRecoveryActions: vi.fn(async () => ({ actions: [fixture.action] })),
    getAgentRecoveryModels: vi.fn(async () => ({
      models: [{ provider: "codex", id: "alternate", label: "Alternate" }],
      policy: fixture.action.policy,
    })),
    confirmAgentRecoveryAction: vi.fn<ReceiptRpc>(async () => receipt),
    getAgentRecoveryAction: vi.fn<ReceiptRpc>(async () => receipt),
    reconcileAgentRecoveryAction: vi.fn<ReceiptRpc>(async () => receipt),
    waitForAgentRecoveryAction: vi.fn<ReceiptRpc>(async () => receipt),
  };
}
beforeEach(() => {
  fixture = structuredClone(publicFixture);
  expect(fixture.receipt).toMatchObject({ status: "accepted", nativeTurnId: "native-2" });
  receipt = {
    action: fixture.receipt,
    operationId: fixture.receipt.actionId,
    restoration: fixture.restoration,
  };
  // Display the public offer at its controlled issuance clock, without dispatch.
  vi.spyOn(Date, "now").mockReturnValue(fixture.action.expiresAt - 600_000);
  runtime.active = true;
  runtime.snapshot = {
    client: makeClient(),
    connectionStatus: "online",
    clientGeneration: 1,
    connectionEpoch: 1,
    activeConnectionId: "current",
  };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const source = () => ({ serverId: "host", agentId: fixture.action.agentId });
async function confirm() {
  const view = render(<RecoveryEntry source={source()} allowOffers />);
  await waitFor(() => expect(view.getByText("固定模型")).toBeTruthy());
  fireEvent.click(view.getByText("固定模型"));
  const button = view.getByText("确认恢复操作");
  fireEvent.click(button);
  fireEvent.click(button);
  await waitFor(() => expect(view.getByText("原生已接受")).toBeTruthy());
  return view;
}
function sanitized(view: ReturnType<typeof render>) {
  for (const text of [fixture.receipt.error!, privateError, "PRIVATE", "confirmedBy"])
    expect(view.container.innerHTML).not.toContain(text);
  expect(view.queryByText("确认恢复操作")).toBeNull();
}
function save(label: string, view: ReturnType<typeof render>) {
  const dir = process.env.PASEO_PRESENTATION_EVIDENCE;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${label}.html`), view.container.innerHTML, { flag: "wx" });
  const client = runtime.snapshot.client;
  writeFileSync(
    join(dir, `${label}.json`),
    JSON.stringify(
      {
        fixtureIdentity: "synthetic-public-accepted-error",
        fixtureSha256,
        fixtureHashInput: "JSON.stringify(publicFixture)",
        accepted: receipt.action.status,
        nativeTurnId: receipt.action.nativeTurnId,
        confirms: client.confirmAgentRecoveryAction.mock.calls,
        reads: client.getAgentRecoveryAction.mock.calls,
        reconciles: client.reconcileAgentRecoveryAction.mock.calls,
        limits:
          "Mounted JSDOM/real RecoveryEntry and binding hook; synthetic public fixture; controlled RPC; no native dispatch or private observation provenance",
      },
      null,
      2,
    ) + "\n",
    { flag: "wx" },
  );
}

describe("mounted accepted-plus-error public presentation", () => {
  it("keeps public fixed/null restoration truth through confirm, read, same-ID reconcile and remount", async () => {
    const client = runtime.snapshot.client;
    let view = await confirm();
    save("fixed-confirm", view);
    expect(view.getByText(incomplete)).toBeTruthy();
    expect(view.queryByText(/恢复待确认/)).toBeNull();
    sanitized(view);
    fireEvent.click(view.getByText("手动核对"));
    await waitFor(() => expect(client.reconcileAgentRecoveryAction).toHaveBeenCalledTimes(1));
    expect(view.getByText(incomplete)).toBeTruthy();
    save("fixed-reconcile", view);
    view.unmount();
    view = render(<RecoveryEntry source={source()} allowOffers={false} />);
    await waitFor(() => expect(client.getAgentRecoveryAction).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(view.getByText(incomplete)).toBeTruthy());
    fireEvent.click(view.getByText("手动核对"));
    await waitFor(() => expect(client.reconcileAgentRecoveryAction).toHaveBeenCalledTimes(2));
    expect(view.getByText("原生已接受")).toBeTruthy();
    sanitized(view);
    expect(client.confirmAgentRecoveryAction).toHaveBeenCalledTimes(1);
    for (const call of [
      ...client.confirmAgentRecoveryAction.mock.calls,
      ...client.getAgentRecoveryAction.mock.calls,
      ...client.reconcileAgentRecoveryAction.mock.calls,
    ])
      expect(call.slice(0, 2)).toEqual([fixture.action.agentId, fixture.action.actionId]);
    expect(receipt.action).toEqual(fixture.receipt);
    save("fixed-remount", view);
  });

  it.each(["pending", "restored", "failed", "lost"] as const)(
    "keeps once %s restoration independent of the accepted finalization error",
    async (status) => {
      fixture.action = { ...fixture.action, kind: "once" };
      receipt = {
        ...receipt,
        action: { ...receipt.action, kind: "once", error: privateError },
        restoration: { status, error: privateError },
      };
      let view = render(<RecoveryEntry source={source()} allowOffers />);
      await waitFor(() => expect(view.getByText("一次性换模型")).toBeTruthy());
      fireEvent.click(view.getByText("一次性换模型"));
      fireEvent.click(view.getByText("确认恢复操作"));
      await waitFor(() => expect(view.getByText(restorationLabels[status])).toBeTruthy());
      expect(view.getByText("原生已接受")).toBeTruthy();
      expect(view.getByText(incomplete)).toBeTruthy();
      expect(view.getByText(restorationError)).toBeTruthy();
      sanitized(view);
      fireEvent.click(view.getByText("手动核对"));
      await waitFor(() =>
        expect(runtime.snapshot.client.reconcileAgentRecoveryAction).toHaveBeenCalledTimes(1),
      );
      view.unmount();
      view = render(<RecoveryEntry source={source()} allowOffers={false} />);
      await waitFor(() => expect(view.getByText(restorationLabels[status])).toBeTruthy());
      expect(view.getByText(incomplete)).toBeTruthy();
      expect(view.getByText(restorationError)).toBeTruthy();
      sanitized(view);
      const client = runtime.snapshot.client;
      expect(client.confirmAgentRecoveryAction).toHaveBeenCalledTimes(1);
      expect(client.getAgentRecoveryAction.mock.calls[0].slice(0, 2)).toEqual([
        fixture.action.agentId,
        fixture.action.actionId,
      ]);
      expect(client.reconcileAgentRecoveryAction.mock.calls[0].slice(0, 2)).toEqual([
        fixture.action.agentId,
        fixture.action.actionId,
      ]);
      save(`once-${status}`, view);
    },
  );

  it.each(["pending", "restored", "failed", "lost"] as const)(
    "retains a sanitized independent %s restoration error with clean acceptance",
    async (status) => {
      const { error: _error, ...action } = receipt.action;
      receipt = { ...receipt, action, restoration: { status, error: privateError } };
      const view = await confirm();
      expect(view.getByText(restorationLabels[status])).toBeTruthy();
      expect(view.getByText(restorationError)).toBeTruthy();
      expect(view.queryByText(incomplete)).toBeNull();
      sanitized(view);
      save(`independent-${status}`, view);
    },
  );

  it.each(["fixed", "once"] as const)("preserves clean accepted %s compatibility", async (kind) => {
    const { error: _error, ...action } = receipt.action;
    fixture.action = { ...fixture.action, kind };
    receipt = { ...receipt, action: { ...action, kind }, restoration: null };
    const view = render(<RecoveryEntry source={source()} allowOffers />);
    await waitFor(() =>
      expect(view.getByText(kind === "fixed" ? "固定模型" : "一次性换模型")).toBeTruthy(),
    );
    fireEvent.click(view.getByText(kind === "fixed" ? "固定模型" : "一次性换模型"));
    fireEvent.click(view.getByText("确认恢复操作"));
    await waitFor(() => expect(view.getByText("原生已接受")).toBeTruthy());
    expect(view.queryByText(incomplete)).toBeNull();
    expect(view.queryByText(restorationError)).toBeNull();
    expect(view.queryByText("手动核对")).toBeNull();
    sanitized(view);
  });

  it("discards an obsolete delayed read after a newer same-ID reconciliation", async () => {
    const client = runtime.snapshot.client;
    const view = await confirm();
    let resolve!: (value: Receipt) => void;
    client.getAgentRecoveryAction.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    await waitFor(() => expect(client.getAgentRecoveryAction).toHaveBeenCalledTimes(1), {
      timeout: 2500,
    });
    fireEvent.click(view.getByText("手动核对"));
    await waitFor(() => expect(client.reconcileAgentRecoveryAction).toHaveBeenCalledTimes(1));
    const { error: _error, ...clean } = receipt.action;
    await act(async () => {
      resolve({ ...receipt, action: clean });
    });
    expect(view.getByText(incomplete)).toBeTruthy();
    expect(client.confirmAgentRecoveryAction).toHaveBeenCalledTimes(1);
    save("obsolete-read", view);
  });

  it("aborts a delayed reconciliation when the retained panel becomes inactive", async () => {
    const client = runtime.snapshot.client;
    const view = await confirm();
    let resolve!: (value: Receipt) => void;
    client.reconcileAgentRecoveryAction.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    fireEvent.click(view.getByText("手动核对"));
    await waitFor(() => expect(client.reconcileAgentRecoveryAction).toHaveBeenCalledTimes(1));
    const call = client.reconcileAgentRecoveryAction.mock.calls[0];
    runtime.active = false;
    view.rerender(<RecoveryEntry source={source()} allowOffers />);
    await act(async () => {
      resolve(receipt);
    });
    expect(call[2].signal.aborted).toBe(true);
    expect(view.queryByText("原生已接受")).toBeNull();
    expect(client.confirmAgentRecoveryAction).toHaveBeenCalledTimes(1);
  });
});
