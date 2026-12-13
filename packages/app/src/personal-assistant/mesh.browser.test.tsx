import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { Mesh } from "./mesh";
import { mountComponent, rpcFixture } from "./rpc-fixture";
afterEach(cleanup);
test("authenticated continuation preserves the session and cursor and exposes failed recovery", async () => {
  let state = "connected";
  let rejectRecovery = true;
  const f = rpcFixture({
    "execution-mesh/connection.open": () => ({ state }),
    "execution-mesh/connection.state": () => ({ state }),
    "execution-mesh/connection.lost": () => {
      state = "disconnected";
      return { state };
    },
    "execution-mesh/connection.recover": () => {
      if (rejectRecovery) throw new Error("Certificate rejected");
      state = "connected";
      return { state };
    },
    "execution-mesh/connection.close": () => {
      state = "closed";
      return null;
    },
  });
  mountComponent(<Mesh />, f, { storage: true, meshContinuation: true });
  const pin = `sha256:${"a".repeat(64)}`;
  for (const [label, value] of [
    ["续接连接 ID", "connection1"],
    ["续接节点 ID", "node1"],
    ["续接会话 ID", "original-session"],
    ["续接证书 Pin", pin],
  ])
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  await userEvent.click(screen.getByRole("button", { name: "建立已认证连接" }));
  await screen.findByText(/connection1.*connected/);
  fireEvent.change(screen.getByLabelText("最后已确认游标"), { target: { value: "42" } });
  await userEvent.click(screen.getByRole("button", { name: "标记连接丢失" }));
  await screen.findByText(/connection1.*disconnected/);
  await userEvent.click(screen.getByRole("button", { name: "恢复原会话连接" }));
  await screen.findByText(/Certificate rejected/);
  expect(screen.getByText(/connection1.*disconnected/)).toBeTruthy();
  rejectRecovery = false;
  await userEvent.click(screen.getByRole("button", { name: "恢复原会话连接" }));
  await screen.findByText(/connection1.*connected/);
  await userEvent.click(screen.getByRole("button", { name: "关闭续接连接" }));
  await waitFor(() => expect(screen.queryByLabelText("最后已确认游标")).toBe(null));
  const calls = f.send.mock.calls.map(
    ([v]) =>
      v.message.payload as {
        operation: string;
        requestId: string;
        input: object;
      },
  );
  expect(calls.find((v) => v.operation === "connection.open")!.input).toEqual({
    connectionId: "connection1",
    nodeId: "node1",
    sessionId: "original-session",
    pin,
  });
  expect(calls.find((v) => v.operation === "connection.lost")!.input).toEqual({
    connectionId: "connection1",
    cursor: 42,
  });
  const retries = calls.filter((v) => v.operation === "connection.recover");
  expect(retries).toHaveLength(2);
  expect(retries[1].requestId).toBe(retries[0].requestId);
  expect(calls.every((v) => !/launch|approve|confirm/.test(v.operation))).toBe(true);
});
test("native provider history advances its opaque cursor with an unchanged time window", async () => {
  const f = rpcFixture({
    "execution-mesh/nativeHistory": (input: { query: { cursor?: string } }) =>
      input.query.cursor
        ? { items: [{ id: "b", sessionId: "session", at: 100, text: "Older message" }] }
        : {
            items: [{ id: "a", sessionId: "session", at: 200, text: "Newest message" }],
            cursor: "cursor1",
          },
  });
  mountComponent(<Mesh />, f, { storage: true, nativeHistory: true });
  fireEvent.change(screen.getByLabelText("历史执行器 ID"), { target: { value: "codex" } });
  fireEvent.change(screen.getByLabelText("历史会话 ID"), { target: { value: "session" } });
  fireEvent.click(screen.getByRole("button", { name: "读取原始历史" }));
  await screen.findByText("Newest message");
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "下一页历史" }).getAttribute("aria-disabled"),
    ).not.toBe("true"),
  );
  fireEvent.click(screen.getByRole("button", { name: "下一页历史" }));
  await waitFor(() =>
    expect(f.send.mock.calls.map(([v]) => JSON.stringify(v.message.payload))).toEqual(
      expect.arrayContaining([expect.stringContaining('"cursor":"cursor1"')]),
    ),
  );
  await screen.findByText("Older message");
  const calls = f.send.mock.calls.filter(
    ([v]) => (v.message.payload as { operation: string }).operation === "nativeHistory",
  );
  const first = (calls[0][0].message.payload as { input: { query: { until: number } } }).input;
  const last = (
    calls.at(-1)![0].message.payload as { input: { query: { until: number; cursor: string } } }
  ).input;
  expect(last.query.until).toBe(first.query.until);
  expect(last.query.cursor).toBe("cursor1");
});
test("lease rejection is visible and cannot enable renewal", async () => {
  const f = rpcFixture({
    "execution-mesh/reserve": () => {
      throw new Error("Pool exhausted");
    },
  });
  mountComponent(<Mesh />, f);
  fireEvent.change(screen.getByLabelText("租约任务 ID"), { target: { value: "task1" } });
  fireEvent.change(screen.getByLabelText("租约资源池"), { target: { value: "pool1" } });
  fireEvent.click(screen.getByRole("button", { name: "分配执行租约" }));
  await screen.findByText(/Pool exhausted/);
  expect(screen.queryByRole("button", { name: "续期租约" })).toBe(null);
  expect(screen.queryByText(/主机已返回操作结果/)).toBe(null);
});
test("mesh reserves, renews and releases the exact fenced lease", async () => {
  const lease = {
    id: "lease1",
    taskId: "task1",
    fence: 4,
    expiresAt: Date.now() + 30000,
    nodeId: "node1",
  };
  const f = rpcFixture({
    "execution-mesh/reserve": lease,
    "execution-mesh/renew": { ...lease, expiresAt: Date.now() + 60000 },
    "execution-mesh/release": null,
  });
  mountComponent(<Mesh />, f);
  fireEvent.change(screen.getByLabelText("租约任务 ID"), { target: { value: "task1" } });
  fireEvent.change(screen.getByLabelText("租约资源池"), { target: { value: "pool1" } });
  fireEvent.click(screen.getByRole("button", { name: "分配执行租约" }));
  await screen.findByText(/lease1.*fence.*4/);
  fireEvent.click(screen.getByRole("button", { name: "续期租约" }));
  await waitFor(() =>
    expect(
      f.send.mock.calls.some(
        ([v]) =>
          JSON.stringify(v).includes('"operation":"renew"') &&
          JSON.stringify(v).includes('"fence":4'),
      ),
    ).toBe(true),
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "释放租约" }).getAttribute("aria-disabled")).not.toBe(
      "true",
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "释放租约" }));
  await screen.findByText("租约已释放");
});
test("mesh operation catalog cannot invent unavailable leases or continuation", async () => {
  const f = rpcFixture();
  mountComponent(<Mesh />, f, {
    storage: true,
    operations: { "execution-mesh": { query: ["nodes"], mutate: [] } },
  });
  expect(screen.getByRole("button", { name: "分配执行租约" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  expect(screen.getByRole("button", { name: "建立已认证连接" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
});
