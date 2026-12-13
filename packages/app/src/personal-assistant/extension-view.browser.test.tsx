/* oxlint-disable react-perf/jsx-no-new-object-as-prop -- Literal fixture view state. */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { ExtensionView } from "./extension-view";
import { Extensions } from "./extensions";
import { rpcFixture, mountComponent } from "./rpc-fixture";
afterEach(cleanup);
afterEach(() => vi.restoreAllMocks());
test("signed preview commit and retained-version rollback are explicit and independent of execution", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const manifest = {
    id: "demo",
    protocol: 1,
    version: "2.0.0",
    command: ["node", "main.js"],
    contributes: [],
    dependencies: {},
  };
  let installed: unknown = null;
  const f = rpcFixture({
    "extension-compatibility/preview": {
      id: "preview1",
      packageId: "demo",
      manifest,
      keyId: "key1",
      keyFingerprint: "verified-key",
      artifactDigest: "verified-artifact",
      catalogDigest: "verified-catalog",
      expires: Date.now() + 60000,
      dependencies: {},
    },
    "extension-compatibility/installed": () => installed,
    "extension-compatibility/commit": () => {
      installed = {
        id: "demo",
        version: "2.0.0",
        digest: "verified-artifact",
        manifest: JSON.stringify(manifest),
        path: "pkg",
        revision: 1,
      };
      return installed;
    },
    "extension-compatibility/rollback": () => {
      installed = { ...(installed as object), version: "1.0.0", revision: 2 };
      return installed;
    },
  });
  mountComponent(<Extensions />, f, { storage: true, extensionMarket: true });
  for (const [label, value] of [
    ["软件包 ID", "demo"],
    ["签名目录（Base64）", "e30="],
    ["目录签名（Base64）", "YWJj"],
    ["可信密钥 ID", "key1"],
  ])
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "验证签名并预览" }));
  await screen.findByText(/verified-key/);
  fireEvent.click(screen.getByRole("button", { name: "安装此预览" }));
  await screen.findByText(/demo.*2.0.0.*修订/);
  fireEvent.change(screen.getByLabelText("回滚至保留版本"), { target: { value: "1.0.0" } });
  fireEvent.click(screen.getByRole("button", { name: "回滚保留版本" }));
  await screen.findByText(/demo.*1.0.0.*修订/);
  expect(
    f.send.mock.calls.some(
      ([v]) => (v.message.payload as { operation: string }).operation === "start",
    ),
  ).toBe(false);
});
test("UI15 renders diagram vectors and static sandboxed HTML without executable code", async () => {
  const result = render(
    <ExtensionView
      disabled={false}
      dispatch={vi.fn()}
      view={{
        sections: [
          {
            items: [
              {
                type: "diagram",
                alt: "Vector",
                view_box: [0, 0, 100, 100],
                nodes: [{ kind: "rect", x: 10, y: 20, w: 30, h: 40 }],
              },
              { type: "html", title: "Static", html: "<h1>Safe</h1><script>window.bad=1</script>" },
            ],
          },
        ],
      }}
    />,
  );
  expect(result.container.querySelector("svg rect")?.getAttribute("width")).toBe("30");
  const frame = result.container.querySelector("iframe")!;
  expect(frame.getAttribute("sandbox")).toBe("");
  expect(frame.getAttribute("srcdoc")).not.toContain("<script>");
});
test("UI15 resolves expressions, local sets, typed forms and displayed progress", async () => {
  const dispatch = vi.fn(async () => {});
  render(
    <ExtensionView
      disabled={false}
      dispatch={dispatch}
      view={{
        model: { amount: 2 },
        sections: [
          {
            items: [
              { type: "text", text: { $expr: ["fmt", "Amount {0}", ["get", "amount"]] } },
              { type: "progress", label: "Completion", ratio: 0.5 },
              { type: "field", name: "title", label: "Title", kind: "text" },
              {
                type: "button",
                title: "Add local",
                action: { id: "local", set: { amount: { $expr: ["add", ["get", "amount"], 1] } } },
              },
              { type: "button", title: "Send form", action: { id: "save", submit: true } },
            ],
          },
        ],
      }}
    />,
  );
  await screen.findByText("Amount 2");
  fireEvent.click(screen.getByRole("button", { name: "Add local" }));
  await screen.findByText("Amount 3");
  expect(dispatch).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Hello" } });
  fireEvent.click(screen.getByRole("button", { name: "Send form" }));
  await waitFor(() =>
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ id: "save" }), {
      title: "Hello",
    }),
  );
  expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("50");
});
test("extension call lifecycle uses only manifest-declared methods and real RPC", async () => {
  const manifest = {
    id: "demo",
    version: "1.0.0",
    protocol: 1,
    command: ["node", "index.js"],
    contributes: [{ point: "ui", id: "main", version: 1, methods: ["ui.render", "ui.action"] }],
    dependencies: {},
  };
  const f = rpcFixture({
    "extension-compatibility/installed": {
      id: "demo",
      version: "1.0.0",
      digest: "abc",
      manifest: JSON.stringify(manifest),
      path: "pkg",
      revision: 1,
    },
    "extension-compatibility/start": { runId: "r" },
    "extension-compatibility/call": {
      sections: [
        {
          items: [
            { type: "text", text: "Live extension" },
            { type: "field", name: "name", label: "Name", kind: "text" },
            { type: "button", title: "Apply", action: { id: "apply", submit: true } },
          ],
        },
      ],
    },
  });
  mountComponent(<Extensions />, f, {
    storage: true,
    extensionMarket: true,
    extensionExecution: true,
  });
  fireEvent.change(screen.getByLabelText("软件包 ID"), { target: { value: "demo" } });
  fireEvent.click(screen.getByRole("button", { name: "查询已安装版本" }));
  await screen.findByRole("button", { name: "启动扩展" });
  fireEvent.click(screen.getByRole("button", { name: "启动扩展" }));
  await screen.findByText(/执行状态：已启动/);
  fireEvent.click(screen.getByRole("button", { name: "main" }));
  await screen.findByText(/界面：main/);
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "渲染扩展界面" }).hasAttribute("disabled")).toBe(
      false,
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "渲染扩展界面" }));
  await waitFor(() =>
    expect(
      f.send.mock.calls.map(([v]) => (v.message.payload as { operation: string }).operation),
    ).toContain("call"),
  );
  await waitFor(() => expect(screen.queryByRole("alert")?.textContent ?? "").toBe(""));
  await screen.findByText("Live extension");
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Alice" } });
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  await waitFor(() =>
    expect(f.send.mock.calls.some(([v]) => JSON.stringify(v).includes('"name":"Alice"'))).toBe(
      true,
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "停止扩展" }));
  await waitFor(() =>
    expect(
      f.send.mock.calls.some(
        ([v]) => (v.message.payload as { operation: string }).operation === "stop",
      ),
    ).toBe(true),
  );
});
test("an extension startup completing after navigation is stopped using the original run ID", async () => {
  let completeStart!: (value: unknown) => void;
  const start = new Promise((resolve) => {
    completeStart = resolve;
  });
  const manifest = {
    id: "demo",
    version: "1.0.0",
    protocol: 1,
    command: ["node", "index.js"],
    contributes: [],
    dependencies: {},
  };
  const f = rpcFixture({
    "extension-compatibility/installed": {
      id: "demo",
      version: "1.0.0",
      digest: "abc",
      manifest: JSON.stringify(manifest),
      path: "pkg",
      revision: 1,
    },
    "extension-compatibility/start": () => start,
    "extension-compatibility/stop": null,
  });
  mountComponent(<Extensions />, f, {
    storage: true,
    extensionMarket: true,
    extensionExecution: true,
  });
  fireEvent.change(screen.getByLabelText("软件包 ID"), { target: { value: "demo" } });
  await userEvent.click(screen.getByRole("button", { name: "查询已安装版本" }));
  await screen.findByRole("button", { name: "启动扩展" });
  await userEvent.click(screen.getByRole("button", { name: "启动扩展" }));
  await waitFor(() =>
    expect(
      f.send.mock.calls.some(
        ([v]) => (v.message.payload as { operation: string }).operation === "start",
      ),
    ).toBe(true),
  );
  cleanup();
  expect(
    f.send.mock.calls.some(
      ([v]) => (v.message.payload as { operation: string }).operation === "stop",
    ),
  ).toBe(false);
  completeStart({ runId: "ignored-response-id" });
  await waitFor(() =>
    expect(
      f.send.mock.calls.some(
        ([v]) => (v.message.payload as { operation: string }).operation === "stop",
      ),
    ).toBe(true),
  );
  const calls = f.send.mock.calls.map(
    ([v]) =>
      v.message.payload as {
        operation: string;
        input: { runId: string };
      },
  );
  expect(calls.find((v) => v.operation === "stop")!.input.runId).toBe(
    calls.find((v) => v.operation === "start")!.input.runId,
  );
  expect(calls.filter((v) => v.operation === "stop")).toHaveLength(1);
});
