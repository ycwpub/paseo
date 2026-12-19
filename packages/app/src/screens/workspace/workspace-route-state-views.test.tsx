import { createElement, isValidElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderWorkspaceRouteGate } from "./workspace-route-state-views";
import type { WorkspaceRouteState } from "./workspace-route-state";

describe("workspace route gate history handoff", () => {
  it("keeps original history alongside an explicit recovery action without invoking it", () => {
    let recoveries = 0;
    const history = createElement("history-transcript");
    const gate = renderWorkspaceRouteGate({
      serverId: "host-a",
      state: {
        kind: "archived",
        hostName: "Laptop",
        recovery: {
          kind: "recoverable",
          recovery: {
            kind: "recoverable",
            workspaceId: "workspace-a",
            workspaceName: "Feature",
            action: "unarchive",
            branch: null,
          },
          phase: "ready",
          error: null,
        },
      },
      archivedHistory: history,
      actions: {
        onRetryHost: () => {},
        onManageHost: () => {},
        onOpenSessions: () => {},
        onDismissMissingWorkspace: () => {},
        onRecoverWorkspace: () => recoveries++,
        onRetryRecoveryInspection: () => {},
      },
    });
    expect(isValidElement<{ history?: ReactNode; onRecover: () => void }>(gate)).toBe(true);
    if (!isValidElement<{ history?: ReactNode; onRecover: () => void }>(gate)) {
      throw new Error("Expected archived recovery gate");
    }
    expect(gate.props.history).toBe(history);
    expect(recoveries).toBe(0);
    gate.props.onRecover();
    expect(recoveries).toBe(1);
  });

  it("does not attach an archived history surface to active or unreachable routes", () => {
    const states: WorkspaceRouteState[] = [
      { kind: "ready" },
      {
        kind: "unreachable",
        hostName: "Laptop",
        connectionStatus: "offline",
        lastError: null,
        helloRejection: null,
      },
      {
        kind: "reconnecting",
        hostName: "Laptop",
        connectionStatus: "offline",
        lastError: null,
        helloRejection: null,
      },
    ];
    for (const state of states) {
      const gate = renderWorkspaceRouteGate({
        serverId: "host-a",
        state,
        archivedHistory: createElement("history-transcript"),
        actions: {
          onRetryHost: () => {},
          onManageHost: () => {},
          onOpenSessions: () => {},
          onDismissMissingWorkspace: () => {},
          onRecoverWorkspace: () => {},
          onRetryRecoveryInspection: () => {},
        },
      });
      if (isValidElement<{ history?: ReactNode }>(gate)) {
        expect(gate.props.history).toBeUndefined();
      } else {
        expect(gate).toBeNull();
      }
    }
  });

  it("keeps a cached workspace route visible instead of blank while reconnecting", () => {
    const onOpenSessions = vi.fn();
    const gate = renderWorkspaceRouteGate({
      serverId: "host-a",
      state: {
        kind: "reconnecting",
        hostName: "Laptop",
        connectionStatus: "offline",
        lastError: "relay unreachable",
        helloRejection: null,
      },
      actions: {
        onRetryHost: () => {},
        onManageHost: () => {},
        onOpenSessions,
        onDismissMissingWorkspace: () => {},
        onRecoverWorkspace: () => {},
        onRetryRecoveryInspection: () => {},
      },
    });
    expect(isValidElement<{ state?: WorkspaceRouteState; onOpenSessions?: () => void }>(gate)).toBe(
      true,
    );
    if (!isValidElement<{ state?: WorkspaceRouteState; onOpenSessions?: () => void }>(gate)) {
      throw new Error("Expected reconnecting workspace host gate");
    }
    expect(gate.props.state?.kind).toBe("reconnecting");
    gate.props.onOpenSessions?.();
    expect(onOpenSessions).toHaveBeenCalledTimes(1);
  });
});
