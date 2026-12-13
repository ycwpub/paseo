import { userEvent } from "vitest/browser";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { Domains } from "./domains";
import { mountComponent, rpcFixture } from "./rpc-fixture";
afterEach(cleanup);
test("pages edit every typed element and expose full revision history and keyset readings", async () => {
  const page = {
    id: "page1",
    title: "Metrics",
    status: "kept",
    version: 3,
    paused: false,
    elements: [
      { key: "water", label: "Water", kind: "metric", value: 250 },
      { key: "note", label: "Note", kind: "text", value: "Original" },
    ],
  };
  const f = rpcFixture({
    "domains/pages.list": [page],
    "domains/pages.history": [
      { version: 1, title: "Original definition", elements: page.elements, watch: null },
      { version: 2, title: "Revised definition", elements: page.elements, watch: null },
    ],
    "domains/pages.readings": (input: { afterReadingId?: string }) =>
      input.afterReadingId
        ? [{ id: "reading-next", key: "water", value: 300, at: "2026-12-12T02:00:00Z" }]
        : Array.from({ length: 50 }, (_, i) => ({
            id: `reading-${i}`,
            key: "water",
            value: i,
            at: "2026-12-12T01:00:00Z",
          })),
  });
  mountComponent(<Domains />, f);
  await userEvent.click(screen.getByRole("button", { name: "页面" }));
  await screen.findByLabelText("页面元素：Metrics / Water");
  fireEvent.change(screen.getByLabelText("页面元素：Metrics / Water"), {
    target: { value: "350" },
  });
  fireEvent.change(screen.getByLabelText("页面元素：Metrics / Note"), {
    target: { value: "Changed" },
  });
  await userEvent.click(screen.getByRole("button", { name: "保存页面内容" }));
  await waitFor(() =>
    expect(
      f.send.mock.calls.some(([v]) =>
        JSON.stringify(v).includes(
          '"elements":[{"key":"water","value":350},{"key":"note","value":"Changed"}]',
        ),
      ),
    ).toBe(true),
  );
  await userEvent.click(screen.getByRole("button", { name: "读取页面完整历史" }));
  await screen.findByText(/Original definition.*版本 1/);
  await screen.findByText(/Revised definition.*版本 2/);
  await userEvent.click(screen.getByRole("button", { name: "选择恢复版本：1" }));
  await userEvent.click(screen.getByRole("button", { name: "恢复历史页面" }));
  await waitFor(() =>
    expect(
      f.send.mock.calls.some(([v]) =>
        JSON.stringify(v).includes('"expectedVersion":3,"restoreVersion":1'),
      ),
    ).toBe(true),
  );
  await userEvent.click(screen.getByRole("button", { name: "下一页页面读数" }));
  await screen.findByText(/300/);
  expect(
    f.send.mock.calls.some(([v]) => JSON.stringify(v).includes('"afterReadingId":"reading-49"')),
  ).toBe(true);
  expect(screen.getByRole("button", { name: "下一页页面读数" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  await userEvent.click(screen.getByRole("button", { name: "页面读数首页" }));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "下一页页面读数" }).getAttribute("aria-disabled"),
    ).not.toBe("true"),
  );
});
