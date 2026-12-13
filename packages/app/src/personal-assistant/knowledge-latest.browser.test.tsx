import { userEvent } from "vitest/browser";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { Knowledge } from "./knowledge";
import { mountComponent, rpcFixture } from "./rpc-fixture";
afterEach(cleanup);
afterEach(() => vi.restoreAllMocks());
test("knowledge points and source lists forward opaque source cursors", async () => {
  const cursor = { sourceId: "source", entryId: "entry", key: "opaque" };
  const f = rpcFixture({
    "knowledge-archive/listRecords": { items: [], next: null },
    "knowledge-archive/listSources": { items: [], next: cursor },
    "knowledge-archive/listEntities": { items: [] },
    "knowledge-archive/listKnowledge": (i: { after?: unknown }) => ({
      items: [
        {
          sourceId: "s",
          entryId: "e",
          topicId: "t",
          kind: "fact",
          text: i.after ? "Second point" : "First point",
        },
      ],
      next: i.after ? null : cursor,
    }),
  });
  mountComponent(<Knowledge />, f);
  await userEvent.click(screen.getByRole("button", { name: "实体与知识点" }));
  await screen.findByText(/First point/);
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "下一页知识点" }).getAttribute("aria-disabled"),
    ).not.toBe("true"),
  );
  await userEvent.click(screen.getByRole("button", { name: "下一页知识点" }));
  await screen.findByText(/Second point/);
  await userEvent.click(screen.getByRole("button", { name: "归档来源" }));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "下一页来源" }).getAttribute("aria-disabled"),
    ).not.toBe("true"),
  );
  await userEvent.click(await screen.findByRole("button", { name: "下一页来源" }));
  await waitFor(() =>
    expect(
      f.send.mock.calls.filter(([v]) =>
        JSON.stringify(v).includes(
          '"after":{"sourceId":"source","entryId":"entry","key":"opaque"}',
        ),
      ).length,
    ).toBe(2),
  );
});
test("archive attachment uses record identity and downloaded bytes, not a remote placeholder", async () => {
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const r = {
    sourceId: "s",
    id: "e",
    title: "Record",
    body: "Body",
    attachments: [
      {
        name: "proof.txt",
        size: 2,
        hash: "8f434346648f6b96df89dda901c5176b10a6d83961dd3c1ac88b59b2dc327aa4",
      },
    ],
  };
  const f = rpcFixture({
    "knowledge-archive/listSources": { items: [] },
    "knowledge-archive/listRecords": { items: [r] },
    "knowledge-archive/readRecord": r,
    "knowledge-archive/readAttachment": { base64: "aGk=" },
  });
  mountComponent(<Knowledge />, f);
  await userEvent.click(await screen.findByRole("button", { name: "阅读全文：Record" }));
  await userEvent.click(await screen.findByRole("button", { name: "下载归档附件：proof.txt" }));
  await waitFor(() => expect(click).toHaveBeenCalledOnce());
  expect(
    f.send.mock.calls.some(([v]) =>
      JSON.stringify(v).includes('"sourceId":"s","entryId":"e","name":"proof.txt"'),
    ),
  ).toBe(true);
});
