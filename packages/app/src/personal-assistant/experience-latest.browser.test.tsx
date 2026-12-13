import { userEvent } from "vitest/browser";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { Experience } from "./experience";
import { mountComponent, rpcFixture } from "./rpc-fixture";
afterEach(cleanup);
function payload(value: { message: object }) {
  return (value.message as { payload: unknown }).payload as {
    operation: string;
    input: { clientSubmitId: string };
  };
}
const card = {
  id: "card",
  conversationId: "chat",
  title: "Decision",
  kind: "form",
  fields: [{ id: "answer", label: "Answer", kind: "text", required: true }],
  values: {},
  revision: 2,
  createdAt: 1,
  updatedAt: 1,
};
async function openCards() {
  fireEvent.change(screen.getByLabelText("卡片所属会话 ID"), { target: { value: "chat" } });
  await userEvent.click(screen.getByRole("button", { name: "读取会话卡片" }));
  await screen.findByLabelText("Answer");
}
test("delivery registration uses the same persisted submission key after navigation", async () => {
  const f = rpcFixture({
    "personal-experience/listCards": [card],
    "personal-experience/listSubmissions": [
      {
        id: "submission",
        cardId: "card",
        clientSubmitId: "old",
        values: { answer: "First" },
        expectedRevision: 2,
        delivery: "local_only",
        createdAt: 1,
      },
    ],
    "personal-experience/actions.register": { id: "existing-delivery", state: "sent", attempts: 1 },
  });
  for (let visit = 0; visit < 2; visit++) {
    mountComponent(<Experience />, f, { storage: true, experienceActions: true });
    await openCards();
    await userEvent.click(await screen.findByRole("button", { name: "登记交付：submission" }));
    await screen.findByText(/existing-delivery.*sent/);
    expect(screen.getByRole("button", { name: "交付到原助手" }).getAttribute("aria-disabled")).toBe(
      "true",
    );
    cleanup();
  }
  const calls = f.send.mock.calls
    .map(([v]) => v.message.payload as { operation: string; input: { clientActionId: string } })
    .filter((v) => v.operation === "actions.register");
  expect(calls).toHaveLength(2);
  expect(calls[1].input.clientActionId).toBe(calls[0].input.clientActionId);
  expect(
    f.send.mock.calls.some(
      ([v]) => (v.message.payload as { operation: string }).operation === "actions.deliver",
    ),
  ).toBe(false);
});
test("avatar settings persist only the supported preset and expected revision", async () => {
  const f = rpcFixture({ "personal-experience/getSettings": { revision: 3, avatar: "persona" } });
  mountComponent(<Experience />, f);
  await userEvent.click(await screen.findByRole("button", { name: "像素" }));
  await userEvent.click(screen.getByRole("button", { name: "保存主机头像" }));
  await waitFor(() =>
    expect(
      f.send.mock.calls.some(
        ([v]) =>
          payload(v).operation === "setSettings" &&
          JSON.stringify(v).includes('"expectedRevision":3,"avatar":"persona-pixel"'),
      ),
    ).toBe(true),
  );
  expect(
    f.send.mock.calls
      .filter(([v]) => payload(v).operation === "setSettings")
      .every(([v]) => !JSON.stringify(v).includes('"tier"')),
  ).toBe(true);
});
test("repeat submissions remain available and retry uses the same submission id", async () => {
  let attempts = 0;
  const f = rpcFixture({
    "personal-experience/listCards": [card],
    "personal-experience/submitCard": () => {
      if (++attempts === 1) throw new Error("Reply lost");
      return { id: "submission", delivery: "local_only" };
    },
  });
  mountComponent(<Experience />, f, { storage: true, experienceActions: true });
  await openCards();
  fireEvent.change(screen.getByLabelText("Answer"), { target: { value: "First" } });
  await userEvent.click(screen.getByRole("button", { name: "提交表单（仅服务内保存）" }));
  await screen.findByText(/Reply lost/);
  await waitFor(() =>
    expect(
      screen
        .getByRole("button", { name: "提交表单（仅服务内保存）" })
        .getAttribute("aria-disabled"),
    ).not.toBe("true"),
  );
  await userEvent.click(screen.getByRole("button", { name: "提交表单（仅服务内保存）" }));
  await screen.findByText(/主机已返回操作结果/);
  fireEvent.change(screen.getByLabelText("Answer"), { target: { value: "Second" } });
  await waitFor(() =>
    expect(
      screen
        .getByRole("button", { name: "提交表单（仅服务内保存）" })
        .getAttribute("aria-disabled"),
    ).not.toBe("true"),
  );
  await userEvent.click(screen.getByRole("button", { name: "提交表单（仅服务内保存）" }));
  await waitFor(() => expect(attempts).toBe(3));
  const inputs = f.send.mock.calls
    .filter(([v]) => payload(v).operation === "submitCard")
    .map(([v]) => payload(v).input);
  expect(inputs[0].clientSubmitId).toBe(inputs[1].clientSubmitId);
  expect(inputs[2].clientSubmitId).not.toBe(inputs[1].clientSubmitId);
});
test("share creation uses authoritative version and refuses protected replies", async () => {
  const f = rpcFixture({
    "personal-experience/info": { sharePortalUrl: "https://fixture.test/persona-shares/view" },
    "personal-experience/shares.source": {
      conversationId: "chat",
      version: "source-v4",
      title: "Chat",
      trusted: true,
      protected: false,
      replies: [
        { id: "reply", role: "assistant", text: "Visible", protected: false },
        { id: "secret", role: "assistant", text: "Secret", protected: true },
      ],
    },
    "personal-experience/shares.create": { id: "share", token: "a".repeat(43) },
  });
  mountComponent(<Experience />, f, { storage: true, assistantShares: true });
  fireEvent.change(screen.getByLabelText("分享来源会话 ID"), { target: { value: "chat" } });
  await userEvent.click(screen.getByRole("button", { name: "读取权威分享来源" }));
  await screen.findByRole("button", { name: "分享单条回复：reply" });
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "分享单条回复：reply" }).getAttribute("aria-disabled"),
    ).not.toBe("true"),
  );
  await userEvent.click(screen.getByRole("button", { name: "分享单条回复：reply" }));
  await waitFor(() =>
    expect(JSON.stringify(f.send.mock.calls.map(([v]) => v.message.payload))).toContain(
      '"operation":"shares.create"',
    ),
  );
  expect(screen.queryByRole("button", { name: "分享单条回复：secret" })).toBe(null);
  await screen.findByText(/分享令牌（仅本次展示）/);
  expect(
    f.send.mock.calls.some(([v]) =>
      JSON.stringify(v).includes(
        '"expectedSourceVersion":"source-v4","kind":"reply","replyId":"reply"',
      ),
    ),
  ).toBe(true);
  expect(screen.queryByText(/Secret/)).toBe(null);
});
test("share creation forwards optional password and derives a public page link", async () => {
  const f = rpcFixture({
    "personal-experience/info": { sharePortalUrl: "https://fixture.test/persona-shares/view" },
    "personal-experience/shares.source": {
      conversationId: "chat",
      version: "source-v4",
      title: "Chat",
      trusted: true,
      protected: false,
      replies: [],
    },
    "personal-experience/shares.create": { id: "share", token: "a".repeat(43) },
  });
  mountComponent(<Experience />, f, { storage: true, assistantShares: true });
  fireEvent.change(screen.getByLabelText("分享来源会话 ID"), { target: { value: "chat" } });
  await userEvent.click(screen.getByRole("button", { name: "读取权威分享来源" }));
  await screen.findByRole("button", { name: "分享整个会话快照（一日）" });
  fireEvent.change(screen.getByLabelText("分享密码（可选，至少8位）"), {
    target: { value: "separate-secret" },
  });
  await userEvent.click(screen.getByRole("button", { name: "分享整个会话快照（一日）" }));
  const link = await screen.findByText(/公开分享页：/);
  expect(link.textContent).toBe(
    `公开分享页：https://fixture.test/persona-shares#token=${"a".repeat(43)}`,
  );
  expect(
    f.send.mock.calls.some(([v]) => JSON.stringify(v).includes('"password":"separate-secret"')),
  ).toBe(true);
});
test("no-daemon demo route renders isolated cards and cannot send", async () => {
  const { default: PersonaDemoRoute } = await import("../app/persona-demo");
  render(<PersonaDemoRoute />);
  await screen.findByText("Plan a quiet afternoon");
  expect(screen.getAllByText(/ISOLATED DEMO - no daemon, no external messages/).length).toBeGreaterThan(
    0,
  );
  expect(screen.getByRole("button", { name: "Send unavailable" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
});
test("review replies carry thread visibility and quote and use configured portal", async () => {
  const review = {
    id: "review",
    title: "Review",
    sections: [{ id: "card", title: "Decision", kind: "live", values: { status: "Ready" } }],
    createdAt: 1,
    expiresAt: Date.now() + 86400000,
    revoked: false,
    invites: [],
    comments: [
      {
        id: "comment",
        sectionId: "card",
        body: "Please verify",
        author: "Reviewer",
        status: "open",
        revision: 2,
        createdAt: 1,
      },
    ],
  };
  const f = rpcFixture({
    "personal-experience/info": { reviewPortalUrl: "https://fixture.test/persona-review" },
    "personal-experience/listReviews": [review],
    "personal-experience/getReview": review,
  });
  mountComponent(<Experience />, f);
  await userEvent.click(await screen.findByRole("button", { name: "查看评审：Review" }));
  await userEvent.click(await screen.findByRole("button", { name: "回复评论：comment" }));
  fireEvent.change(screen.getByLabelText("评审评论正文"), { target: { value: "Verified" } });
  fireEvent.change(screen.getByLabelText("引用原文（可选）"), { target: { value: "Ready" } });
  await userEvent.click(screen.getByRole("button", { name: "内部" }));
  await userEvent.click(screen.getByRole("button", { name: "提交评审评论" }));
  await waitFor(() =>
    expect(
      f.send.mock.calls.some(
        ([v]) =>
          JSON.stringify(v).includes('"parentId":"comment"') &&
          JSON.stringify(v).includes('"visibility":"internal"') &&
          JSON.stringify(v).includes('"quote":{"text":"Ready"}'),
      ),
    ).toBe(true),
  );
  await screen.findByText(/https:\/\/fixture.test\/persona-review/);
});
test("delivery unknown remains inspectable but is never blindly retried", async () => {
  const f = rpcFixture({
    "personal-experience/listCards": [card],
    "personal-experience/listSubmissions": [
      {
        id: "submission",
        cardId: "card",
        clientSubmitId: "old",
        values: { answer: "First" },
        expectedRevision: 2,
        delivery: "local_only",
        createdAt: 1,
      },
    ],
    "personal-experience/actions.register": { id: "delivery", state: "unknown", attempts: 1 },
  });
  mountComponent(<Experience />, f, { storage: true, experienceActions: true });
  await openCards();
  await userEvent.click(await screen.findByRole("button", { name: "登记交付：submission" }));
  await screen.findByText(/unknown/);
  expect(screen.getByRole("button", { name: "交付到原助手" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  expect(f.send.mock.calls.some(([v]) => payload(v).operation === "send")).toBe(false);
});
test("new cards build multiple typed fields rather than a raw JSON payload", async () => {
  const f = rpcFixture({ "personal-experience/listCards": [card] });
  mountComponent(<Experience />, f);
  await openCards();
  fireEvent.change(screen.getByLabelText("新卡片标题"), { target: { value: "Choices" } });
  fireEvent.change(screen.getByLabelText("表单字段标签"), { target: { value: "Mode" } });
  await userEvent.click(screen.getByRole("button", { name: "选择字段" }));
  fireEvent.change(screen.getByLabelText("选项（每行一个）"), { target: { value: "One\nTwo" } });
  await userEvent.click(screen.getByRole("button", { name: "添加表单字段" }));
  await userEvent.click(screen.getByRole("button", { name: "创建体验卡片" }));
  await waitFor(() =>
    expect(
      f.send.mock.calls.some(([v]) =>
        JSON.stringify(v).includes('"kind":"choice","options":["One","Two"]'),
      ),
    ).toBe(true),
  );
});
