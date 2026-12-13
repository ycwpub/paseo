import React, { act, useCallback } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import { I18nextProvider } from "react-i18next";
import type { QueuedInputProjection } from "@getpaseo/protocol/queued-input-messages";
import { i18n } from "@/i18n/i18next";
import { DaemonQueueControls } from "./daemon-queue-controls";
import {
  useDaemonQueuedInput,
  type DaemonQueuedInputPort,
  type DaemonQueuedInputEntry,
} from "./use-daemon-queued-input";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
const container = document.createElement("div");
document.body.appendChild(container);
const root = createRoot(container);
afterEach(() => act(() => root.render(null)));

test("the verified three-row queue hides delivery receipts and closes the unknown record through the daemon", async () => {
  await i18n.changeLanguage("zh-CN");
  let records: QueuedInputProjection[] = ["delivered", "unknown", "delivered"].map(
    (status, index) => ({
      inputId: `input-${index}`,
      agentId: "agent",
      revision: 3,
      status: status as QueuedInputProjection["status"],
      prompt: "argos同比自动屏蔽的消息黑白名单，和argos告警归因任务对齐",
      resources: { selectedMcpServerIds: [], selectedSkillIds: [] },
    }),
  );
  let closed: string | null = null;
  const port: DaemonQueuedInputPort = {
    listQueuedInputs: async () => ({ records }),
    deleteQueuedInput: async (agentId, inputId, revision) => {
      expect([agentId, inputId, revision]).toEqual(["agent", "input-1", 3]);
      closed = inputId;
      records = records.map((record) =>
        record.inputId === inputId ? { ...record, status: "deleted", revision: 4 } : record,
      );
      return { record: records[1] };
    },
    editQueuedInput: async () => {
      throw new Error("Unexpected edit");
    },
    reorderQueuedInputs: async () => {
      throw new Error("Unexpected reorder");
    },
    steerQueuedInput: async () => {
      throw new Error("Unexpected resend");
    },
    reconcileQueuedInput: async () => ({ record: records[1] }),
  };
  function Queue() {
    const queue = useDaemonQueuedInput({
      client: port,
      agentId: "agent",
      enabled: true,
      hasAgent: true,
    });
    const { remove, reconcile } = queue;
    const onRemove = useCallback(
      (entry: DaemonQueuedInputEntry) => {
        void remove(entry.inputId, entry.revision);
      },
      [remove],
    );
    const onReconcile = useCallback(
      (entry: DaemonQueuedInputEntry) => {
        void reconcile(entry.inputId);
      },
      [reconcile],
    );
    return (
      <DaemonQueueControls
        entries={queue.entries}
        phase={queue.phase}
        error={queue.error}
        disabled={false}
        onRefresh={queue.refresh}
        onRemove={onRemove}
        onReconcile={onReconcile}
        onEdit={noop}
        onReorder={noop}
        onSteer={asyncNoop}
      />
    );
  }
  await act(async () =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <Queue />
      </I18nextProvider>,
    ),
  );
  expect(container.querySelectorAll('[data-testid="daemon-queue-status-delivered"]')).toHaveLength(
    0,
  );
  expect(container.querySelectorAll('[data-testid="daemon-queue-status-unknown"]')).toHaveLength(1);
  expect(container.textContent).toContain("关闭记录不会重发或取消消息");
  const button = container.querySelector('[aria-label="关闭记录"]') as HTMLElement;
  expect(button).not.toBeNull();
  expect(button.getBoundingClientRect().width).toBeGreaterThan(0);
  await act(async () => button.click());
  expect(closed).toBe("input-1");
  expect(records[1].status).toBe("deleted");
  expect(container.querySelector('[data-testid="daemon-queue"]')).toBeNull();
});

function noop() {}
async function asyncNoop() {}
