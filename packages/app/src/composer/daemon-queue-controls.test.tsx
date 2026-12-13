// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DaemonQueueControls } from "@/composer/daemon-queue-controls";
import type { DaemonQueuedInputEntry } from "@/composer/use-daemon-queued-input";

afterEach(cleanup);

function entry(
  inputId: string,
  status: DaemonQueuedInputEntry["status"],
  statusKind: DaemonQueuedInputEntry["statusKind"],
  revision = 1,
): DaemonQueuedInputEntry {
  return {
    inputId,
    revision,
    status,
    statusKind,
    prompt: inputId,
    text: inputId,
    resources: { selectedMcpServerIds: [], selectedSkillIds: [] },
  };
}

const baseProps = {
  phase: "ready" as const,
  error: null,
  disabled: false,
  onRefresh: vi.fn(),
  onEdit: vi.fn(),
  onRemove: vi.fn(),
  onReorder: vi.fn(),
  onSteer: vi.fn(async () => undefined),
  onReconcile: vi.fn(),
};

describe("DaemonQueueControls", () => {
  it("renders a status badge per entry and the right controls per status kind", () => {
    const entries = [
      entry("queued-1", "queued", "mutable"),
      entry("unknown-1", "unknown", "uncertain"),
      entry("delivered-1", "delivered", "terminal"),
    ];
    const view = render(<DaemonQueueControls {...baseProps} entries={entries} />);

    expect(view.getByTestId("daemon-queue-status-queued")).toBeTruthy();
    expect(view.getByTestId("daemon-queue-status-unknown")).toBeTruthy();
    expect(view.queryByTestId("daemon-queue-status-delivered")).toBeNull();

    // Mutable entry exposes edit/remove/steer and move controls.
    expect(view.getByTestId("daemon-queue-edit-queued-1")).toBeTruthy();
    expect(view.getByTestId("daemon-queue-remove-queued-1")).toBeTruthy();
    expect(view.getByTestId("daemon-queue-steer-queued-1")).toBeTruthy();
    expect(view.getByTestId("daemon-queue-move-up-queued-1")).toBeTruthy();
    expect(view.getByTestId("daemon-queue-move-down-queued-1")).toBeTruthy();

    // Unknown delivery can be checked or explicitly closed, never edited/resent.
    expect(view.getByTestId("daemon-queue-reconcile-unknown-1")).toBeTruthy();
    expect(view.getByTestId("daemon-queue-dismiss-unknown-1")).toBeTruthy();
    expect(view.queryByTestId("daemon-queue-edit-unknown-1")).toBeNull();

    // Terminal entry has no actions.
    expect(view.queryByTestId("daemon-queue-edit-delivered-1")).toBeNull();
    expect(view.queryByTestId("daemon-queue-reconcile-delivered-1")).toBeNull();
  });

  it("hides the track when it contains only final receipts", () => {
    const view = render(
      <DaemonQueueControls
        {...baseProps}
        entries={[
          entry("delivered", "delivered", "terminal"),
          entry("deleted", "deleted", "terminal"),
          entry("expired", "expired", "terminal"),
        ]}
      />,
    );
    expect(view.container.firstChild).toBeNull();
  });

  it("closes unknown delivery with its original revision but cannot close an in-flight delivery", () => {
    const onRemove = vi.fn();
    const unknown = entry("unknown", "unknown", "uncertain", 3);
    const view = render(
      <DaemonQueueControls
        {...baseProps}
        onRemove={onRemove}
        entries={[unknown, entry("in-flight", "delivering", "uncertain")]}
      />,
    );
    view.getByTestId("daemon-queue-dismiss-unknown").click();
    expect(onRemove).toHaveBeenCalledWith(unknown);
    expect(view.queryByTestId("daemon-queue-dismiss-in-flight")).toBeNull();
  });

  it("shows a loading notice", () => {
    const view = render(<DaemonQueueControls {...baseProps} phase="loading" entries={[]} />);
    expect(view.getByTestId("daemon-queue-loading")).toBeTruthy();
  });

  it("shows the error and refreshes on demand", () => {
    const onRefresh = vi.fn();
    const view = render(
      <DaemonQueueControls
        {...baseProps}
        phase="error"
        error="Host disconnected"
        entries={[]}
        onRefresh={onRefresh}
      />,
    );
    expect(view.getByTestId("daemon-queue-error")).toBeTruthy();
    view.getByTestId("daemon-queue-refresh").click();
    expect(onRefresh).toHaveBeenCalledOnce();
  });

  it("renders nothing for the no-capability phase", () => {
    const view = render(<DaemonQueueControls {...baseProps} phase="no-capability" entries={[]} />);
    expect(view.container.firstChild).toBeNull();
  });

  it("reorders by moving a mutable entry and passes the full mutable order back", () => {
    const onReorder = vi.fn();
    const entries = [
      entry("queued-1", "queued", "mutable"),
      entry("queued-2", "queued", "mutable"),
      entry("unknown-1", "unknown", "uncertain"),
    ];
    const view = render(
      <DaemonQueueControls {...baseProps} entries={entries} onReorder={onReorder} />,
    );

    // Move queued-2 (index 1) up; the new mutable order is [queued-2, queued-1].
    view.getByTestId("daemon-queue-move-up-queued-2").click();
    expect(onReorder).toHaveBeenCalledWith([
      expect.objectContaining({ inputId: "queued-2" }),
      expect.objectContaining({ inputId: "queued-1" }),
    ]);
  });

  it("steers by invoking the callback with the entry", async () => {
    const onSteer = vi.fn(async () => undefined);
    const entries = [entry("queued-1", "queued", "mutable")];
    const view = render(<DaemonQueueControls {...baseProps} entries={entries} onSteer={onSteer} />);
    view.getByTestId("daemon-queue-steer-queued-1").click();
    expect(onSteer).toHaveBeenCalledWith(expect.objectContaining({ inputId: "queued-1" }));
  });
});
