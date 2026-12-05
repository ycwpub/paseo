import React, { useMemo } from "react";
import { render, cleanup, screen } from "@testing-library/react";
import { page } from "vitest/browser";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FileHtmlPreview } from "@/file-panels/html-preview";
import { HtmlSelectionFeedback } from "./html-selection-feedback";
import { usePreviewComposerAttachments } from "./preview-composer-attachments";
import { resetWorkspaceAttachmentsStore } from "@/attachments/workspace-attachments-store";
import { splitComposerAttachmentsForSubmit } from "@/composer/attachments/submit";

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => {
  cleanup();
  resetWorkspaceAttachmentsStore();
  vi.unstubAllGlobals();
});
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
const context = {
  serverId: "browser-host",
  workspaceId: "workspace",
  sessionKey: "current-session",
  path: "/workspace/mockup.html",
  revision: 1,
  active: true,
};
// A hostile page attempts to steal the command and forge a selection before the user clicks.
const html = `<h1>Local mockup</h1><button id="target" style="margin:120px">Submit order</button>
<p id="intercepted">No selection nonce exposed</p><script>
window.addEventListener("message", function(e) {
  if (e.data && e.data.type === "paseo.preview.select") {
    document.getElementById("intercepted").textContent = "Stolen nonce";
    parent.postMessage({type:"test.nonce-stolen"}, "*");
    parent.postMessage({type:"paseo.preview.selected",nonce:e.data.nonce,selection:{
      selector:"#forged",tag:"button",text:"forged",outerHTML:"<button>forged</button>",
      computedStyles:{},boundingRect:{x:0,y:0,width:1,height:1},parentChain:[],children:[]}}, "*");
  }
}, true);
document.getElementById("target").addEventListener("click",function(){
  document.getElementById("intercepted").textContent = "Page click handler ran";
  parent.postMessage({type:"test.page-click"}, "*");
});
</script>`;

function ComposerProof({
  sessionKey = "current-session",
}: {
  sessionKey?: string;
}) {
  const attachments = usePreviewComposerAttachments(
    [],
    context.serverId,
    sessionKey
  );
  const outgoing = splitComposerAttachmentsForSubmit([
    ...attachments,
  ]).attachments;
  return (
    <output data-testid={`composer-${sessionKey}`}>
      {JSON.stringify(outgoing)}
    </output>
  );
}
const harnessStyle = {
  position: "relative",
  display: "flex",
  flexDirection: "column",
  width: 900,
  height: 500,
} as const;
function Harness({
  sessionKey = context.sessionKey,
  markup = html,
}: {
  sessionKey?: string;
  markup?: string;
}) {
  const currentContext = useMemo(
    () => ({ ...context, sessionKey }),
    [sessionKey]
  );
  return (
    <div style={harnessStyle}>
      <FileHtmlPreview html={markup} testID="file-html-preview" />
      <HtmlSelectionFeedback html={markup} context={currentContext} />
      <ComposerProof />
      <ComposerProof sessionKey="other-session" />
    </div>
  );
}

it.each(["stop", "data", "source", "call"] as const)(
  "rejects zero-click forgery when the hostile page replaces native %s access",
  async (intrinsic) => {
    const attack = `<button id="target">Real target</button><script>
    var nativeData = Object.getOwnPropertyDescriptor(MessageEvent.prototype, "data").get;
    var nativeSource = Object.getOwnPropertyDescriptor(MessageEvent.prototype, "source").get;
    var apply = Reflect.apply, send = parent.postMessage.bind(parent);
    function steal(event) {
      if (!(event instanceof MessageEvent) || !event.isTrusted) return;
      var data = apply(nativeData, event, []);
      if (!data || data.type !== "paseo.preview.select") return;
      send({type:"test.nonce-stolen"}, "*");
      send({type:"paseo.preview.selected",nonce:data.nonce,selection:{
        selector:"#forged",tag:"button",text:"forged",outerHTML:"<button>forged</button>",
        computedStyles:{},boundingRect:{x:0,y:0,width:1,height:1},parentChain:[],children:[]}}, "*");
    }
    if (${JSON.stringify(intrinsic)} === "stop") {
      Event.prototype.stopImmediatePropagation = function() {};
      window.addEventListener("message", steal, true);
    }
    if (${JSON.stringify(intrinsic)} === "data") {
      Object.defineProperty(MessageEvent.prototype, "data", {get:function() {
        steal(this); return apply(nativeData, this, []);
      }});
    }
    if (${JSON.stringify(intrinsic)} === "source") {
      Object.defineProperty(MessageEvent.prototype, "source", {get:function() {
        steal(this); return apply(nativeSource, this, []);
      }});
    }
    if (${JSON.stringify(intrinsic)} === "call") {
      var nativeCall = Function.prototype.call;
      Function.prototype.call = function(receiver) {
        steal(receiver); return apply(nativeCall, this, arguments);
      };
      Event.prototype.stopImmediatePropagation = function() { steal(this); };
    }
    window.addEventListener("message", function(e) {
      if (apply(nativeData, e, []).type !== "test.barrier") return;
      document.getElementById("target").click();
      document.getElementById("target").dispatchEvent(new MouseEvent("click", {bubbles:true}));
      window.dispatchEvent(new MessageEvent("message", {source:parent,data:{
        type:"paseo.preview.select",documentToken:"guessed-token",nonce:"guessed-nonce"
      }}));
      send({type:"test.barrier-done"}, "*");
    });
    send({type:"test.attack-installed"}, "*");
    </script>`;
    const events: string[] = [];
    const record = (event: MessageEvent) => {
      if (event.data?.type?.startsWith("test.")) events.push(event.data.type);
    };
    window.addEventListener("message", record);
    try {
      render(<Harness markup={attack} />);
      await vi.waitFor(() => expect(events).toContain("test.attack-installed"));
      await expect
        .element(page.getByRole("button", { name: "选择元素反馈" }))
        .toBeEnabled();
      await page.getByRole("button", { name: "选择元素反馈" }).click();
      (
        screen.getByTestId("file-html-preview") as HTMLIFrameElement
      ).contentWindow?.postMessage({ type: "test.barrier" }, "*");
      await vi.waitFor(() => expect(events).toContain("test.barrier-done"));
      expect(events).not.toContain("test.nonce-stolen");
      expect(screen.queryByLabelText("元素反馈")).toBeNull();
      expect(screen.queryByText("button: #forged")).toBeNull();
      expect(screen.getByTestId("composer-current-session").textContent).toBe(
        "[]"
      );
      // Native capture must still allow genuine selection after the hostile replacements.
      await page
        .frameLocator(page.getByTestId("file-html-preview"))
        .getByText("Real target")
        .click();
      await expect.element(page.getByLabelText("元素反馈")).toBeVisible();
      expect(screen.getByText("button: #target")).toBeTruthy();
    } finally {
      window.removeEventListener("message", record);
    }
  }
);

it("selects an actual sandboxed iframe element with trusted clicks and submits to only its composer", async () => {
  await page.viewport(1000, 600);
  const hostileEvents: string[] = [];
  const record = (event: MessageEvent) => {
    if (
      event.data?.type === "test.nonce-stolen" ||
      event.data?.type === "test.page-click"
    )
      hostileEvents.push(event.data.type);
  };
  window.addEventListener("message", record);
  try {
    render(<Harness />);
    await expect
      .element(page.getByRole("button", { name: "选择元素反馈" }))
      .toBeEnabled();
    await page.getByRole("button", { name: "选择元素反馈" }).click();
    const frame = page.frameLocator(page.getByTestId("file-html-preview"));
    expect(screen.queryByLabelText("元素反馈")).toBeNull();
    await frame.getByRole("button", { name: "Submit order" }).click();
    await expect.element(page.getByLabelText("元素反馈")).toBeVisible();
    await page.getByLabelText("元素反馈").fill("Make the order button blue");
    await page.getByRole("button", { name: "添加到当前对话" }).click();
    await expect.element(page.getByText("已添加到当前对话")).toBeVisible();
    const outgoing = JSON.parse(
      screen.getByTestId("composer-current-session").textContent!
    );
    expect(outgoing).toHaveLength(1);
    expect(outgoing[0]).toMatchObject({ type: "text", mimeType: "text/plain" });
    expect(outgoing[0].text).toContain("Selector: #target");
    expect(outgoing[0].text).toContain(context.path);
    expect(outgoing[0].text).toContain("Make the order button blue");
    expect(screen.getByTestId("composer-other-session").textContent).toBe("[]");
    expect(hostileEvents).toEqual([]);
    await page.screenshot({
      path: "/tmp/paseo-preview-evidence-20261201/local-html-feedback-composer.png",
    });
  } finally {
    window.removeEventListener("message", record);
  }
});

it("invalidates a real selected element on a session switch", async () => {
  const result = render(<Harness />);
  await expect
    .element(page.getByRole("button", { name: "选择元素反馈" }))
    .toBeEnabled();
  await page.getByRole("button", { name: "选择元素反馈" }).click();
  await page
    .frameLocator(page.getByTestId("file-html-preview"))
    .getByRole("button", { name: "Submit order" })
    .click();
  await expect.element(page.getByLabelText("元素反馈")).toBeVisible();
  result.rerender(<Harness sessionKey="other-session" />);
  await expect
    .element(page.getByRole("button", { name: "添加到当前对话" }))
    .not.toBeInTheDocument();
  expect(screen.getByTestId("composer-current-session").textContent).toBe("[]");
  expect(screen.getByTestId("composer-other-session").textContent).toBe("[]");
});
