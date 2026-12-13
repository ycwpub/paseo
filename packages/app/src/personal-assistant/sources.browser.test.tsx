import { userEvent } from "vitest/browser";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { Connectors } from "./connectors";
import { Domains } from "./domains";
import { mountComponent, rpcFixture } from "./rpc-fixture";
afterEach(cleanup);
afterEach(() => vi.restoreAllMocks());
test("mail search follows source UID cursor and exposes attachments", async () => {
  const f = rpcFixture({
    "connector-runtime/list": [
      {
        connectorId: "mail1",
        kind: "mail",
        account: "a@b.com",
        enabled: true,
        settings: { mailboxes: ["INBOX"] },
      },
    ],
    "connector-runtime/sourceCapabilities": ["search", "files"],
    "connector-runtime/search": (i: { args: { operation: string; beforeUid?: number } }) =>
      i.args.operation === "folders"
        ? { folders: [{ path: "INBOX", name: "Inbox" }] }
        : {
            events: [
              {
                sourceItemId: "msg",
                title: i.args.beforeUid ? "Older letter" : "Latest letter",
                text: "Body",
                attachments: [{ name: "proof.bin", size: 2, sourceRef: "a".repeat(64) }],
              },
            ],
            hasMore: !i.args.beforeUid,
            beforeUid: 9,
          },
  });
  mountComponent(<Connectors />, f, { storage: true, mail: true });
  await screen.findByLabelText("来源搜索：mail1");
  await screen.findByRole("button", { name: "Inbox (INBOX)" });
  fireEvent.change(screen.getByLabelText("来源搜索：mail1"), { target: { value: "receipt" } });
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "搜索来源：mail1" }).getAttribute("aria-disabled"),
    ).not.toBe("true"),
  );
  await userEvent.click(screen.getByRole("button", { name: "搜索来源：mail1" }));
  await screen.findByText("Latest letter");
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "下一页来源：mail1" }).getAttribute("aria-disabled"),
    ).not.toBe("true"),
  );
  await userEvent.click(screen.getByRole("button", { name: "下一页来源：mail1" }));
  await screen.findByText("Older letter");
  expect(f.send.mock.calls.some(([v]) => JSON.stringify(v).includes('"beforeUid":9'))).toBe(true);
  expect(screen.getByRole("button", { name: "下载附件：proof.bin" })).toBeTruthy();
});
test("source capability failure leaves search disabled with actual error", async () => {
  const f = rpcFixture({
    "connector-runtime/list": [
      { connectorId: "git", kind: "github", account: "me", enabled: true, settings: {} },
    ],
    "connector-runtime/sourceCapabilities": () => {
      throw new Error("Credential revoked");
    },
  });
  mountComponent(<Connectors />, f, { storage: true, github: true });
  await screen.findByText(/Credential revoked/);
  expect(screen.getByRole("button", { name: "搜索来源：git" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
});
test("page editor patches every element using its own kind and key", async () => {
  const f = rpcFixture({
    "domains/pages.list": [
      {
        id: "p",
        title: "Dashboard",
        version: 2,
        status: "kept",
        paused: false,
        routineId: null,
        elements: [
          { key: "one", label: "First", kind: "text", value: "A" },
          { key: "two", label: "Second", kind: "metric", value: 2 },
        ],
      },
    ],
  });
  mountComponent(<Domains />, f);
  await userEvent.click(screen.getByRole("button", { name: "页面" }));
  await screen.findByLabelText("页面元素：Dashboard / Second");
  fireEvent.change(screen.getByLabelText("页面元素：Dashboard / Second"), {
    target: { value: "7" },
  });
  await userEvent.click(screen.getByRole("button", { name: "保存页面内容" }));
  await waitFor(() =>
    expect(
      f.send.mock.calls.some(([v]) => JSON.stringify(v).includes('"key":"two","value":7')),
    ).toBe(true),
  );
});
test("mail attachment download validates source bytes and refuses digest mismatch", async () => {
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const f = rpcFixture({
    "connector-runtime/list": [
      {
        connectorId: "mail",
        kind: "mail",
        account: "me",
        enabled: true,
        settings: { mailboxes: ["INBOX"] },
      },
    ],
    "connector-runtime/sourceCapabilities": ["search", "files"],
    "connector-runtime/search": {
      events: [
        {
          sourceItemId: "letter",
          title: "Proof",
          text: "Body",
          attachments: [{ name: "proof.txt", size: 2, sourceRef: "x" }],
        },
      ],
    },
    "connector-runtime/files": {
      name: "proof.txt",
      mediaType: "text/plain",
      size: 2,
      contentBase64: "aGk=",
      digest: "0".repeat(64),
    },
  });
  mountComponent(<Connectors />, f, { storage: true, mail: true });
  fireEvent.change(await screen.findByLabelText("来源搜索：mail"), { target: { value: "Proof" } });
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "搜索来源：mail" }).getAttribute("aria-disabled"),
    ).not.toBe("true"),
  );
  await userEvent.click(screen.getByRole("button", { name: "搜索来源：mail" }));
  await waitFor(() =>
    expect(JSON.stringify(f.send.mock.calls.map(([v]) => v.message.payload))).toContain(
      '"query":"Proof"',
    ),
  );
  await userEvent.click(await screen.findByRole("button", { name: "下载附件：proof.txt" }));
  await screen.findByText(/Attachment digest mismatch/);
  expect(click).not.toHaveBeenCalled();
});
test("GitHub reads complete discussion sections and paginates source search", async () => {
  const f = rpcFixture({
    "connector-runtime/list": [
      { connectorId: "git", kind: "github", account: "me", enabled: true, settings: {} },
    ],
    "connector-runtime/sourceCapabilities": ["search", "threads"],
    "connector-runtime/search": (i: { args: { page: number } }) => ({
      total_count: 201,
      items: [
        {
          id: i.args.page,
          title: `PR ${i.args.page}`,
          url: "https://api.github.com/repos/a/b/pulls/1",
        },
      ],
    }),
    "connector-runtime/threads": {
      original: { title: "Original", body: "Proposal" },
      comments: [{ id: 1, body: "Discussion" }],
      reviews: [{ id: 2, body: "Review" }],
      inlineReviews: [{ id: 3, body: "Inline" }],
    },
  });
  mountComponent(<Connectors />, f, { storage: true, github: true });
  fireEvent.change(await screen.findByLabelText("来源搜索：git"), { target: { value: "is:pr" } });
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "搜索来源：git" }).getAttribute("aria-disabled"),
    ).not.toBe("true"),
  );
  await userEvent.click(screen.getByRole("button", { name: "搜索来源：git" }));
  await waitFor(() =>
    expect(JSON.stringify(f.send.mock.calls.map(([v]) => v.message.payload))).toContain(
      '"query":"is:pr"',
    ),
  );
  await userEvent.click(await screen.findByRole("button", { name: "完整讨论：PR 1" }));
  await screen.findByText("Inline");
  await screen.findByText("Review");
  await screen.findByText("Discussion");
  await userEvent.click(screen.getByRole("button", { name: "下一页来源：git" }));
  await screen.findByText("PR 2");
  expect(f.send.mock.calls.some(([v]) => JSON.stringify(v).includes('"page":2'))).toBe(true);
});
