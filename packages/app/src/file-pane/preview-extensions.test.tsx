// @vitest-environment jsdom
import React from "react";
import { describe, expect, it, vi, afterEach } from "vitest";
import {
  render,
  fireEvent,
  cleanup,
  waitFor,
  act,
} from "@testing-library/react";
import { HtmlSelectionFeedback } from "./html-selection-feedback";
import {
  useWorkspaceAttachmentsStore,
  resetWorkspaceAttachmentsStore,
} from "@/attachments/workspace-attachments-store";
import { splitComposerAttachmentsForSubmit } from "@/composer/attachments/submit";
import { readFileSync } from "node:fs";

afterEach(() => {
  cleanup();
  resetWorkspaceAttachmentsStore();
});

const context = {
  serverId: "host-a",
  workspaceId: "workspace-a",
  sessionKey: "session-a",
  path: "/workspace/plan.html",
  revision: 1,
  active: true,
};
const html = "<button id='target'>Submit</button>";
const changedContext = { ...context, sessionKey: "session-b", active: false };

async function setup() {
  const result = render(
    <div>
      <iframe
        data-testid="file-html-preview"
        srcDoc={html}
        sandbox="allow-scripts"
      />
      <HtmlSelectionFeedback html={html} context={context} />
    </div>
  );
  const frame = result.getByTestId("file-html-preview") as HTMLIFrameElement;
  const token = JSON.parse(/var token = ("[^"]*")/.exec(frame.srcdoc)![1]);
  act(() =>
    window.dispatchEvent(
      new MessageEvent("message", {
        source: frame.contentWindow,
        origin: "null",
        data: { type: "paseo.preview.ready", documentToken: token },
      })
    )
  );
  await waitFor(() =>
    expect(
      (
        result.getByRole("button", {
          name: "选择元素反馈",
        }) as HTMLButtonElement
      ).disabled
    ).toBe(false)
  );
  return { result, frame };
}

function select(
  frame: HTMLIFrameElement,
  nonce: string,
  source = frame.contentWindow,
  origin = "null"
) {
  act(() =>
    window.dispatchEvent(
      new MessageEvent("message", {
        source,
        origin,
        data: {
          type: "paseo.preview.selected",
          nonce,
          selection: {
            selector: "#target",
            tag: "button",
            text: "Submit",
            outerHTML: "<button>Submit</button>",
            boundingRect: { x: 0, y: 0, width: 100, height: 30 },
            computedStyles: {},
            parentChain: ["body"],
            children: [],
          },
        },
      })
    )
  );
}

describe("local HTML feedback", () => {
  it("is reachable from canonical file panels and document previews", () => {
    const source = readFileSync("src/file-pane/pane.tsx", "utf8");
    expect(source).toContain("file={handle.file}");
    expect(source).toContain('htmlPanel={panel.id === "builtin:html"}');
    expect(source).toContain("isDocumentPreviewPath(path)");
    expect(source).not.toContain("preview-lifecycle");
  });

  it("provides a selection button and submits real session-scoped browser element context", async () => {
    const { result, frame } = await setup();
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    fireEvent.click(result.getByRole("button", { name: "选择元素反馈" }));
    const command = post.mock.calls.at(-1)?.[0];
    expect(command.type).toBe("paseo.preview.select");
    select(frame, command.nonce);
    fireEvent.change(await result.findByLabelText("元素反馈"), {
      target: { value: "Make this blue" },
    });
    fireEvent.click(result.getByRole("button", { name: "添加到当前对话" }));
    const scopes = useWorkspaceAttachmentsStore.getState().attachmentsByScope;
    expect(Object.keys(scopes)).toEqual(["preview-feedback:host-a:session-a"]);
    const attachments = scopes["preview-feedback:host-a:session-a"];
    expect(attachments[0]).toMatchObject({
      kind: "browser_element",
      attachment: { url: context.path, comment: "Make this blue" },
    });
    const outgoing = splitComposerAttachmentsForSubmit([...attachments])
      .attachments[0];
    expect(outgoing).toMatchObject({ type: "text", mimeType: "text/plain" });
    expect("text" in outgoing && outgoing.text).toContain(context.path);
    expect("text" in outgoing && outgoing.text).toContain("Make this blue");
  });

  it("rejects wrong source, wrong nonce, wrong origin and replayed selections", async () => {
    const { result, frame } = await setup();
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    fireEvent.click(result.getByRole("button", { name: "选择元素反馈" }));
    const nonce = post.mock.calls.at(-1)?.[0].nonce;
    select(frame, nonce, window);
    select(frame, "old-nonce");
    select(frame, nonce, frame.contentWindow, location.origin);
    expect(result.queryByLabelText("元素反馈")).toBeNull();
    select(frame, nonce);
    expect(await result.findByLabelText("元素反馈")).toBeTruthy();
    fireEvent.click(result.getByRole("button", { name: "取消" }));
    select(frame, nonce);
    expect(result.queryByLabelText("元素反馈")).toBeNull();
  });

  it("hides feedback when the preview is showing source instead of an iframe", () => {
    const result = render(
      <div>
        <HtmlSelectionFeedback html={html} context={context} />
      </div>
    );
    expect(result.queryByRole("button", { name: "选择元素反馈" })).toBeNull();
  });

  it("waits for its own document bridge rather than a stale iframe load", () => {
    const result = render(
      <div>
        <iframe
          data-testid="file-html-preview"
          srcDoc={html}
          sandbox="allow-scripts"
        />
        <HtmlSelectionFeedback html={html} context={context} />
      </div>
    );
    const frame = result.getByTestId("file-html-preview") as HTMLIFrameElement;
    const button = result.getByRole("button", {
      name: "选择元素反馈",
    }) as HTMLButtonElement;
    fireEvent.load(frame);
    expect(button.disabled).toBe(true);
    const token = JSON.parse(/var token = ("[^"]*")/.exec(frame.srcdoc)![1]);
    const ready = (source: Window | null, documentToken: string) =>
      act(() =>
        window.dispatchEvent(
          new MessageEvent("message", {
            source,
            origin: "null",
            data: { type: "paseo.preview.ready", documentToken },
          })
        )
      );
    ready(window, token);
    ready(frame.contentWindow, "old-document");
    expect(button.disabled).toBe(true);
    ready(frame.contentWindow, token);
    expect(button.disabled).toBe(false);
  });

  it("removes the toolbar and selection after switching a loaded iframe to source", async () => {
    const { result, frame } = await setup();
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    fireEvent.click(result.getByRole("button", { name: "选择元素反馈" }));
    const nonce = post.mock.calls.at(-1)?.[0].nonce;
    result.rerender(
      <div>
        <pre>{html}</pre>
        <HtmlSelectionFeedback html={html} context={context} />
      </div>
    );
    await waitFor(() =>
      expect(result.queryByRole("button", { name: "选择元素反馈" })).toBeNull()
    );
    select(frame, nonce);
    expect(result.queryByLabelText("元素反馈")).toBeNull();
  });

  it("accepts Escape only from the current frame and selection nonce", async () => {
    const { result, frame } = await setup();
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    fireEvent.click(result.getByRole("button", { name: "选择元素反馈" }));
    const command = post.mock.calls.at(-1)?.[0];
    const cancel = (source: Window | null, nonce: string) =>
      act(() =>
        window.dispatchEvent(
          new MessageEvent("message", {
            source,
            origin: "null",
            data: {
              type: "paseo.preview.cancelled",
              documentToken: command.documentToken,
              nonce,
            },
          })
        )
      );
    cancel(window, command.nonce);
    cancel(frame.contentWindow, "stale");
    expect(result.getByText("点击预览中的元素")).toBeTruthy();
    cancel(frame.contentWindow, command.nonce);
    expect(result.queryByText("点击预览中的元素")).toBeNull();
    select(frame, command.nonce);
    expect(result.queryByLabelText("元素反馈")).toBeNull();
  });

  it("rejects oversized payloads and self-navigation after a loaded preview", async () => {
    const { result, frame } = await setup();
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    fireEvent.click(result.getByRole("button", { name: "选择元素反馈" }));
    const nonce = post.mock.calls.at(-1)?.[0].nonce;
    act(() =>
      window.dispatchEvent(
        new MessageEvent("message", {
          source: frame.contentWindow,
          origin: "null",
          data: {
            type: "paseo.preview.selected",
            nonce,
            selection: { selector: "a".repeat(1001) },
          },
        })
      )
    );
    expect(result.queryByLabelText("元素反馈")).toBeNull();
    const token = JSON.parse(/var token = ("[^"]*")/.exec(frame.srcdoc)![1]);
    act(() =>
      window.dispatchEvent(
        new MessageEvent("message", {
          source: frame.contentWindow,
          origin: "null",
          data: { type: "paseo.preview.closed", documentToken: token },
        })
      )
    );
    select(frame, nonce);
    expect(result.queryByLabelText("元素反馈")).toBeNull();
    expect(
      (
        result.getByRole("button", {
          name: "选择元素反馈",
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);
  });

  it("invalidates selection when document, session or visibility changes", async () => {
    const { result, frame } = await setup();
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    fireEvent.click(result.getByRole("button", { name: "选择元素反馈" }));
    const nonce = post.mock.calls.at(-1)?.[0].nonce;
    select(frame, nonce);
    expect(await result.findByLabelText("元素反馈")).toBeTruthy();
    result.rerender(
      <div>
        <iframe
          data-testid="file-html-preview"
          srcDoc={html}
          sandbox="allow-scripts"
        />
        <HtmlSelectionFeedback html={html} context={changedContext} />
      </div>
    );
    select(frame, nonce);
    expect(result.queryByLabelText("元素反馈")).toBeNull();
    expect(
      Object.keys(useWorkspaceAttachmentsStore.getState().attachmentsByScope)
    ).toEqual([]);
  });
});
