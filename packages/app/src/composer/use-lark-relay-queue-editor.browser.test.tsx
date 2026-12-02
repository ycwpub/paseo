import React, { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { RetainedPanelActivity } from "@/components/retained-panel";
import { useLarkRelayQueueEditor } from "./use-lark-relay-queue-editor";
import type {
  LarkRelayQueueEditorPorts,
  LarkRelayQueueMutationResult,
} from "./lark-relay-queue-editor";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

afterEach(() => vi.unstubAllGlobals());

test("hook retains failed stale edit text, allows cancel recovery, and isolates navigation cleanup", async () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const calls: string[] = [];
  let editor!: ReturnType<typeof useLarkRelayQueueEditor<string>>["editor"];
  let setText!: (text: string) => void;
  let error: string | null = null;
  const mutate: LarkRelayQueueEditorPorts<string>["mutate"] = async ({ action }) => {
    calls.push(action.type);
    if (action.type === "edit")
      return { error: null, editToken: "lease", expiresAt: "2026-12-02T11:00:00Z" };
    if (action.type === "save") return { error: "Invalid or expired edit lease" };
    return { error: null };
  };
  function Harness({ agentId }: { agentId: string }) {
    const [text, updateText] = useState("previous draft");
    setText = updateText;
    const result = useLarkRelayQueueEditor("host", agentId, {
      mutate,
      readDraft: () => text,
      showEdit: updateText,
      restoreDraft: updateText,
      publishStatus: noop,
      scheduleRenewal: noTimer,
      failureMessage: () => "Failed",
    });
    editor = result.editor;
    error = result.state.error;
    return (
      <div>
        <textarea value={text} readOnly />
        <p role="alert">{error}</p>
      </div>
    );
  }
  await act(async () => root.render(<Harness agentId="agent-a" />));
  await act(async () => {
    await editor.begin({ botId: "bot", messageId: "om_b", text: "queued B" });
  });
  act(() => setText("unsaved B"));
  await act(async () => {
    await editor.submit("unsaved B");
  });
  expect(container.querySelector("textarea")?.value).toBe("unsaved B");
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "Invalid or expired edit lease",
  );
  expect(editor.blocksSubmit()).toBe(true);
  await act(async () => {
    await editor.cancel();
  });
  expect(container.querySelector("textarea")?.value).toBe("previous draft");
  expect(editor.blocksSubmit()).toBe(false);
  await act(async () => {
    await editor.begin({ botId: "bot", messageId: "om_c", text: "queued C" });
  });
  await act(async () => root.render(<Harness agentId="agent-b" />));
  expect(container.querySelector("textarea")?.value).toBe("previous draft");
  expect(editor.blocksSubmit()).toBe(false);
  expect(calls).toEqual(["edit", "save", "cancel", "edit", "cancel"]);
  act(() => root.unmount());
  container.remove();
});

function retainedHarness(mutate: LarkRelayQueueEditorPorts<string>["mutate"]) {
  vi.stubGlobal("React", React);
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  let current!: ReturnType<typeof useLarkRelayQueueEditor<string>>;
  const renewals = new Set<() => void>();
  const expiries: string[] = [];
  let mounts = 0;
  function Harness() {
    const [text, setText] = useState(() => {
      mounts++;
      return "previous draft";
    });
    current = useLarkRelayQueueEditor("host", "same-agent", {
      mutate,
      readDraft: () => text,
      showEdit: setText,
      restoreDraft: setText,
      publishStatus: noop,
      scheduleRenewal: (expiry, renew) => {
        expiries.push(expiry);
        renewals.add(renew);
        return () => renewals.delete(renew);
      },
      failureMessage: () => "Failed",
    });
    return <textarea value={text} readOnly />;
  }
  return {
    container,
    current: () => current,
    renewals,
    expiries,
    mounts: () => mounts,
    render: async (active: boolean) => {
      await act(async () =>
        root.render(
          <RetainedPanelActivity active={active}>
            <Harness />
          </RetainedPanelActivity>,
        ),
      );
    },
    cleanup: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

test("hiding a retained same-Agent panel releases its lease and reactivation can edit again", async () => {
  const calls: Array<Parameters<LarkRelayQueueEditorPorts<string>["mutate"]>[0]> = [];
  const h = retainedHarness(async (request) => {
    calls.push(request);
    return {
      error: null,
      editToken: "lease",
      expiresAt: "2026-12-02T11:00:00Z",
    };
  });
  try {
    await h.render(true);
    const editor = h.current().editor;
    await act(async () => editor.begin({ botId: "bot", messageId: "om_b", text: "queued B" }));
    expect(h.renewals.size).toBe(1);
    const staleRenewal = [...h.renewals][0]!;
    await h.render(false);
    expect(h.renewals.size).toBe(0);
    expect(h.container.querySelector("textarea")?.value).toBe("previous draft");
    expect(h.current().state).toEqual({ pending: false, editing: null, error: null });
    expect(calls.at(-1)).toEqual({
      agentId: "same-agent",
      action: { type: "cancel", botId: "bot", messageId: "om_b", token: "lease" },
    });
    await act(async () => {
      staleRenewal();
      await editor.begin({ botId: "bot", messageId: "om_hidden", text: "hidden" });
    });
    expect(calls.map(({ action }) => action.type)).toEqual(["edit", "cancel"]);
    await h.render(true);
    expect(h.current().editor).toBe(editor);
    expect(h.mounts()).toBe(1);
    expect(editor.blocksSubmit()).toBe(false);
    await act(async () => editor.begin({ botId: "bot", messageId: "om_c", text: "queued C" }));
    expect(h.container.querySelector("textarea")?.value).toBe("queued C");
    expect(h.renewals.size).toBe(1);
    await act(async () => editor.renew());
    expect(calls.at(-1)?.action.type).toBe("renew");
    expect(h.renewals.size).toBe(1);
  } finally {
    h.cleanup();
  }
});

test.each([false, true])(
  "releases a late acquire after hiding a retained same-Agent panel (reactivated: %s)",
  async (reactivate) => {
    const calls: Array<Parameters<LarkRelayQueueEditorPorts<string>["mutate"]>[0]> = [];
    let resolve!: (result: LarkRelayQueueMutationResult) => void;
    const acquired = new Promise<LarkRelayQueueMutationResult>((done) => {
      resolve = done;
    });
    const h = retainedHarness(async (request) => {
      calls.push(request);
      if (request.action.type === "edit" && request.action.messageId === "om_b") return acquired;
      return { error: null, editToken: "new-lease", expiresAt: "2026-12-02T12:00:00Z" };
    });
    try {
      await h.render(true);
      const editor = h.current().editor;
      let beginning!: Promise<void>;
      act(() => {
        beginning = editor.begin({ botId: "bot", messageId: "om_b", text: "queued B" });
      });
      await h.render(false);
      if (reactivate) {
        await h.render(true);
        await act(async () => editor.begin({ botId: "bot", messageId: "om_c", text: "queued C" }));
      }
      await act(async () => {
        resolve({ error: null, editToken: "late-lease", expiresAt: "2026-12-02T11:00:00Z" });
        await beginning;
      });
      expect(calls.at(-1)).toEqual({
        agentId: "same-agent",
        action: { type: "cancel", botId: "bot", messageId: "om_b", token: "late-lease" },
      });
      expect(h.container.querySelector("textarea")?.value).toBe(
        reactivate ? "queued C" : "previous draft",
      );
      expect(h.expiries).toEqual(reactivate ? ["2026-12-02T12:00:00Z"] : []);
      expect(h.current().editor).toBe(editor);
      expect(h.mounts()).toBe(1);
    } finally {
      h.cleanup();
    }
  },
);

function noop() {}
function noTimer() {
  return noop;
}
