import React from "react";
import { cleanup, act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import type { PersonaJson } from "@getpaseo/protocol/persona-rpc";
import type { Capabilities, PersonaTransport } from "./rpc";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const storageCapabilities = { storage: true };
const todo = {
  id: "t1",
  title: "核对报告",
  description: "保留证据",
  state: "ready",
  revision: 3,
  priority: "normal",
  dependencies: [],
  blockedByDependencies: false,
  createdAt: "2026-12-12T00:00:00Z",
  updatedAt: "2026-12-12T00:00:00Z",
};
const item = {
  key: "mail-1",
  source: { kind: "mail", account: "me", item: "1" },
  version: "v2",
  body: "请审核预算原文",
  sourceUrl: "https://example.com/mail/1",
  attachments: [],
  tier: "needs_you",
  classification: { by: "rule", reason: "预算审核" },
  revision: 4,
  muted: false,
  folderId: null,
  done: null,
  draft: null,
  members: [],
  mergedInto: null,
};
function transport(overrides: Record<string, unknown> = {}) {
  const reads: Record<string, unknown> = {
    "personal-tasks/listTodos": [todo],
    "personal-tasks/listPlans": [],
    "personal-tasks/listRuns": [],
    "personal-tasks/listReviews": [],
    "personal-tasks/listEvents": [],
    "inbox/listPage": { items: [item], nextAfterKey: null },
    "inbox/folders": [],
    "inbox/get": item,
    "inbox/historyPage": { entries: [], nextBeforeSequence: null },
    "inbox/getTodoLink": null,
    "knowledge-archive/listRecords": { items: [], next: null },
    "knowledge-archive/listSources": { items: [], next: null },
    "knowledge-archive/listEntities": { items: [], next: null },
    "knowledge-archive/listLearning": { items: [], next: null },
    "connector-runtime/list": [],
    "device-tools/devices": [],
    "device-tools/nextConfirmation": null,
    "execution-mesh/nodes": [],
    ...overrides,
  };
  const client = {
    personaQuery: vi.fn<PersonaTransport["personaQuery"]>(
      async (module, operation) =>
        (Object.hasOwn(reads, `${module}/${operation}`)
          ? reads[`${module}/${operation}`]
          : []) as PersonaJson,
    ),
    personaMutate: vi.fn<PersonaTransport["personaMutate"]>(async () => null as PersonaJson),
  } satisfies PersonaTransport;
  return client;
}
async function mount(
  client = transport(),
  capabilities: Capabilities = { storage: true, taskExecution: true },
) {
  const loaded = await import("./workspace").catch(() => null);
  expect(loaded, "Persona workspace is not implemented").not.toBeNull();
  if (!loaded) throw new Error("Missing workspace");
  const openAgent = vi.fn();
  render(
    <loaded.PersonaWorkspace client={client} capabilities={capabilities} openAgent={openAgent} />,
  );
  return { client, openAgent };
}
test("Chinese module navigation exposes all ten domain surfaces", async () => {
  await mount();
  for (const label of [
    "收件箱",
    "知识",
    "领域",
    "来源",
    "录音与回顾",
    "设备",
    "扩展",
    "运行资源",
    "体验与分享",
  ])
    expect(screen.getByRole("button", { name: label })).toBeTruthy();
  await screen.findByText("核对报告");
});
test("todo creation and versioned completion use the same task entity", async () => {
  const { client } = await mount();
  fireEvent.change(screen.getByLabelText("待办标题"), {
    target: { value: "准备会议" },
  });
  fireEvent.click(screen.getByRole("button", { name: "创建待办" }));
  await waitFor(() =>
    expect(client.personaMutate).toHaveBeenCalledWith(
      "personal-tasks",
      "createTodo",
      expect.objectContaining({ title: "准备会议" }),
      expect.objectContaining({ requestId: expect.any(String) }),
    ),
  );
  fireEvent.click(await screen.findByRole("button", { name: "查看待办：核对报告" }));
  fireEvent.click(screen.getByRole("button", { name: "手动完成" }));
  await waitFor(() =>
    expect(client.personaMutate).toHaveBeenCalledWith(
      "personal-tasks",
      "completeTodo",
      { todoId: "t1", expectedRevision: 3 },
      expect.any(Object),
    ),
  );
});
test("launch is disabled when execution is absent and failures remain visible", async () => {
  const client = transport();
  client.personaMutate.mockRejectedValue(
    Object.assign(new Error("Revision changed"), { code: "CONFLICT" }),
  );
  await mount(client, { storage: true, taskExecution: false });
  fireEvent.click(await screen.findByRole("button", { name: "查看待办：核对报告" }));
  expect(screen.getByRole("button", { name: "启动执行" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  fireEvent.click(screen.getByRole("button", { name: "手动完成" }));
  await screen.findByText(/CONFLICT.*Revision changed/);
});
test("Inbox draft and done preserve source version; delivery is not fabricated", async () => {
  const { client } = await mount();
  fireEvent.click(screen.getByRole("button", { name: "收件箱" }));
  fireEvent.click(await screen.findByRole("button", { name: "查看消息：请审核预算原文" }));
  fireEvent.change(await screen.findByLabelText("回复草稿"), {
    target: { value: "审核完成" },
  });
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  await waitFor(() =>
    expect(client.personaMutate).toHaveBeenCalledWith(
      "inbox",
      "saveDraftWithReceipt",
      expect.objectContaining({
        key: "mail-1",
        expectedVersion: "v2",
        expectedRevision: 4,
        body: "审核完成",
      }),
      expect.any(Object),
    ),
  );
  expect(screen.getByRole("button", { name: "回复原消息" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "标记完成" }).getAttribute("aria-disabled")).not.toBe(
      "true",
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "标记完成" }));
  await waitFor(() =>
    expect(client.personaMutate).toHaveBeenCalledWith(
      "inbox",
      "batchDone",
      expect.objectContaining({
        targets: [{ key: "mail-1", expectedVersion: "v2", expectedRevision: 4 }],
      }),
      expect.any(Object),
    ),
  );
});
test("source settings are real structured forms; unsupported activation is disabled", async () => {
  const { client } = await mount();
  fireEvent.click(screen.getByRole("button", { name: "来源" }));
  fireEvent.change(screen.getByLabelText("来源账户"), {
    target: { value: "me@example.com" },
  });
  fireEvent.change(screen.getByLabelText("邮箱文件夹（逗号分隔）"), {
    target: { value: "INBOX, Sent" },
  });
  fireEvent.click(screen.getByRole("button", { name: "保存来源配置" }));
  await waitFor(() =>
    expect(client.personaMutate).toHaveBeenCalledWith(
      "connector-runtime",
      "configure",
      expect.objectContaining({
        kind: "mail",
        account: "me@example.com",
        enabled: false,
        settings: { mailboxes: ["INBOX", "Sent"] },
      }),
      expect.any(Object),
    ),
  );
});
test("device and runtime gaps disable execution and explain absent RPCs", async () => {
  const { client } = await mount();
  fireEvent.click(screen.getByRole("button", { name: "设备" }));
  await screen.findByText(/领取、执行确认和回执属于设备身份/);
  expect(screen.queryByRole("button", { name: "批准原生执行" })).toBe(null);
  fireEvent.click(screen.getByRole("button", { name: "运行资源" }));
  await screen.findByText(/原生历史与续接需主机绑定/);
  expect(screen.getByRole("button", { name: "读取原始历史" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  expect(client.personaMutate).not.toHaveBeenCalled();
});

test("existing conversation and pending permission links open the original Agent", async () => {
  const { PersonaWorkspace } = await import("./workspace");
  const openAgent = vi.fn();
  const conversations = [{ id: "original-agent", title: "主助手", pendingPermissionCount: 2 }];
  render(
    <PersonaWorkspace
      client={transport()}
      capabilities={storageCapabilities}
      openAgent={openAgent}
      conversations={conversations}
    />,
  );
  await screen.findByText("待审批权限 2 项");
  fireEvent.click(screen.getByRole("button", { name: "打开主助手对话" }));
  expect(openAgent).toHaveBeenLastCalledWith("original-agent");
  fireEvent.click(screen.getByRole("button", { name: "处理原会话待审批权限" }));
  expect(openAgent).toHaveBeenLastCalledWith("original-agent");
});

test("refresh keeps an edited task draft and exposes the successful mutation", async () => {
  const { client } = await mount();
  fireEvent.click(await screen.findByRole("button", { name: "查看待办：核对报告" }));
  fireEvent.change(screen.getByLabelText("编辑待办标题"), { target: { value: "未提交的新标题" } });
  fireEvent.click(screen.getByRole("button", { name: "手动完成" }));
  await screen.findByText(/主机已返回操作结果/);
  expect((screen.getByLabelText("编辑待办标题") as HTMLInputElement).value).toBe("未提交的新标题");
  await waitFor(() =>
    expect(
      client.personaQuery.mock.calls.filter(
        ([m, op]) => m === "personal-tasks" && op === "listTodos",
      ).length,
    ).toBeGreaterThan(1),
  );
});

test("a completed execution is reviewed with selected evidence, not self-reported completion", async () => {
  const client = transport({
    "personal-tasks/listTodos": [{ ...todo, state: "review", activeRunId: "run-1" }],
    "personal-tasks/listRuns": [
      {
        id: "run-1",
        agentId: "agent-1",
        status: "succeeded",
        evidence: [{ id: "e1", kind: "test", description: "测试输出" }],
      },
    ],
  });
  const { openAgent } = await mount(client);
  fireEvent.click(await screen.findByRole("button", { name: "查看待办：核对报告" }));
  fireEvent.change(screen.getByLabelText("验收标准"), { target: { value: "测试通过" } });
  await screen.findByText(/测试输出/);
  expect(screen.getByRole("button", { name: "通过验收" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  fireEvent.click(screen.getByRole("button", { name: "选择验收证据：e1" }));
  fireEvent.click(screen.getByRole("button", { name: "通过验收" }));
  await waitFor(() =>
    expect(client.personaMutate).toHaveBeenCalledWith(
      "personal-tasks",
      "review",
      expect.objectContaining({
        todoId: "t1",
        runId: "run-1",
        expectedRevision: 3,
        decision: "accept",
        acceptance: [{ criterion: "测试通过", passed: true, evidenceIds: ["e1"] }],
      }),
      expect.any(Object),
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "打开原 Agent 与待审批权限" }));
  expect(openAgent).toHaveBeenCalledWith("agent-1");
});

test("Inbox loads a saved draft, preserves edits across mute, and undo references its receipt", async () => {
  const client = transport({
    "inbox/get": { ...item, draft: { version: "v2", body: "已保存的预算回复" } },
  });
  await mount(client);
  fireEvent.click(screen.getByRole("button", { name: "收件箱" }));
  fireEvent.click(await screen.findByRole("button", { name: "查看消息：请审核预算原文" }));
  const input = await screen.findByLabelText("回复草稿");
  expect((input as HTMLTextAreaElement).value).toBe("已保存的预算回复");
  fireEvent.change(input, { target: { value: "继续编辑的预算回复" } });
  fireEvent.click(screen.getByRole("button", { name: "静音消息" }));
  await screen.findByText(/主机已返回操作结果/);
  expect((screen.getByLabelText("回复草稿") as HTMLTextAreaElement).value).toBe(
    "继续编辑的预算回复",
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "标记完成" }).getAttribute("aria-disabled")).not.toBe(
      "true",
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "标记完成" }));
  await waitFor(() =>
    expect(client.personaMutate).toHaveBeenCalledWith(
      "inbox",
      "batchDone",
      expect.any(Object),
      expect.any(Object),
    ),
  );
  const call = client.personaMutate.mock.calls.find(([, op]) => op === "batchDone")!;
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "撤销本次完成" }).getAttribute("aria-disabled"),
    ).not.toBe("true"),
  );
  fireEvent.click(screen.getByRole("button", { name: "撤销本次完成" }));
  await waitFor(() =>
    expect(client.personaMutate).toHaveBeenCalledWith(
      "inbox",
      "undo",
      { actionId: (call[2] as { actionId: string }).actionId },
      expect.any(Object),
    ),
  );
});

async function press(name: string) {
  await waitFor(() =>
    expect(screen.getByRole("button", { name }).getAttribute("aria-disabled"), name).not.toBe(
      "true",
    ),
  );
  await act(async () => userEvent.click(screen.getByRole("button", { name })));
}
function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
async function mutation(
  client: ReturnType<typeof transport>,
  module: string,
  operation: string,
  input: object,
) {
  await waitFor(() =>
    expect(client.personaMutate).toHaveBeenCalledWith(
      module,
      operation,
      expect.objectContaining(input),
      expect.objectContaining({ requestId: expect.any(String) }),
    ),
  );
}

test("retry preserves the original batch receipt for undo", async () => {
  const client = transport();
  client.personaMutate.mockRejectedValueOnce(new Error("网络中断，结果未知"));
  await mount(client);
  await press("收件箱");
  fireEvent.click(await screen.findByRole("button", { name: "查看消息：请审核预算原文" }));
  await press("标记完成");
  await screen.findByText(/网络中断/);
  await press("标记完成");
  await waitFor(() => expect(client.personaMutate).toHaveBeenCalledTimes(2));
  const original = client.personaMutate.mock.calls[0];
  expect(client.personaMutate.mock.calls[1]).toEqual(original);
  await press("撤销本次完成");
  await mutation(client, "inbox", "undo", {
    actionId: (original[2] as { actionId: string }).actionId,
  });
});

test("plans keep versioned items, dependencies and original control reasons", async () => {
  const client = transport({
    "personal-tasks/listTodos": [todo, { ...todo, id: "t2", title: "检查来源" }],
    "personal-tasks/listPlans": [
      {
        id: "p1",
        title: "核验计划",
        revision: 2,
        version: 5,
        state: "published",
        items: [{ todoId: "t1", expectedRevision: 3 }],
      },
    ],
  });
  await mount(client);
  await screen.findByText("核对报告");
  fireEvent.click(screen.getAllByRole("button", { name: "加入计划" })[0]);
  fill("计划标题", "新的核验计划");
  await press("创建计划");
  await mutation(client, "personal-tasks", "createPlan", {
    title: "新的核验计划",
    items: [{ todoId: "t1", expectedRevision: 3 }],
  });
  await press("启动计划");
  await mutation(client, "personal-tasks", "launchPlan", { planId: "p1", version: 5 });
  await press("查看待办：核对报告");
  await press("检查来源");
  await press("保存依赖");
  await mutation(client, "personal-tasks", "setDependencies", {
    todoId: "t1",
    expectedRevision: 3,
    dependencies: [{ kind: "after", todoId: "t2" }],
  });
  fill("验收或控制原因", "需要本人核验");
  await press("接管");
  await mutation(client, "personal-tasks", "takeover", {
    todoId: "t1",
    expectedRevision: 3,
    reason: "需要本人核验",
  });
});

test("Inbox filters, folder assignment, merge and conversion retain source targets", async () => {
  const client = transport({
    "inbox/listPage": {
      items: [item, { ...item, key: "mail-2", body: "补充预算附件" }],
      nextAfterKey: null,
    },
    "inbox/folders": [{ id: "f1", name: "预算" }],
  });
  await mount(client);
  await press("收件箱");
  await screen.findByText("补充预算附件");
  fireEvent.click(screen.getAllByRole("button", { name: "需要你" })[0]);
  await waitFor(() =>
    expect(client.personaQuery).toHaveBeenCalledWith(
      "inbox",
      "listPage",
      { limit: 30, tier: "needs_you", done: false },
      expect.any(Object),
    ),
  );
  await press("预算");
  await screen.findByText("补充预算附件");
  await waitFor(() =>
    expect(client.personaQuery).toHaveBeenCalledWith(
      "inbox",
      "listPage",
      expect.objectContaining({ folderId: "f1" }),
      expect.any(Object),
    ),
  );
  for (const button of screen.getAllByRole("button", { name: "选择消息" }))
    await act(async () => userEvent.click(button));
  await press("合并选中消息");
  await mutation(client, "inbox", "merge", {
    targets: [
      { key: "mail-1", expectedVersion: "v2", expectedRevision: 4 },
      { key: "mail-2", expectedVersion: "v2", expectedRevision: 4 },
    ],
  });
  const merge = client.personaMutate.mock.calls.find(([, op]) => op === "merge")!;
  await press("撤销上次批量操作");
  await mutation(client, "inbox", "undo", {
    actionId: (merge[2] as { actionId: string }).actionId,
  });
  await press("查看消息：请审核预算原文");
  await screen.findByLabelText("转换待办标题");
  fireEvent.click(screen.getAllByRole("button", { name: "预算" })[1]);
  await mutation(client, "inbox", "updateItemWithReceipt", {
    key: "mail-1",
    expectedVersion: "v2",
    expectedRevision: 4,
    folderId: "f1",
  });
  fill("转换待办标题", "审核预算");
  await press("转换为待办");
  await mutation(client, "inbox", "convertToTodo", {
    key: "mail-1",
    expectedVersion: "v2",
    expectedRevision: 4,
    title: "审核预算",
  });
});

const archived = {
  id: "a1",
  sourceId: "src1",
  title: "预算知识",
  body: "可核验的预算全文",
  category: "fact",
  summary: "预算摘要",
  revision: 6,
  version: "v3",
  entities: [],
  points: [],
  attachments: [],
};
test("knowledge searches on host, edits a versioned record, and proposes original-review learning", async () => {
  const client = transport({
    "knowledge-archive/search": { items: [archived], next: null },
    "knowledge-archive/readRecord": archived,
  });
  await mount(client, { storage: true, memoryLearning: true });
  await press("知识");
  fill("知识搜索", "预算");
  await press("搜索归档");
  await press("阅读全文：预算知识");
  await screen.findAllByText("可核验的预算全文");
  fill("修订正文", "人工核验正文");
  await press("保存人工修订");
  await mutation(client, "knowledge-archive", "correctRecord", {
    sourceId: "src1",
    entryId: "a1",
    expectedRevision: 6,
    locked: true,
    entry: expect.objectContaining({ body: "人工核验正文" }),
  });
  fill("学习依据的原验收 ID", "review-original");
  fill("建议学习内容", "已核验的预算事实");
  await press("提交学习提议");
  await mutation(client, "knowledge-archive", "proposeLearning", {
    sourceId: "src1",
    entryId: "a1",
    expectedRevision: 6,
    reviewId: "review-original",
  });
  expect(client.personaQuery).toHaveBeenCalledWith(
    "knowledge-archive",
    "search",
    { limit: 30, query: "预算", mode: "fulltext" },
    expect.any(Object),
  );
});

test("knowledge source forgetting requires confirmation and learning errors are visible", async () => {
  const client = transport({
    "knowledge-archive/listSources": {
      items: [{ id: "src1", enabled: true, forgotten: false, revision: 2 }],
      next: null,
    },
    "knowledge-archive/listEntities": {
      items: [
        { name: "预算项目", kind: "project", aliases: ["预算"], sourceId: "src1", entryId: "a1" },
      ],
      next: null,
    },
    "knowledge-archive/listKnowledge": { items: [], next: null },
    "knowledge-archive/listLearning": {
      items: [
        {
          id: "lp1",
          sourceId: "src1",
          entryId: "a1",
          reviewId: "r1",
          revision: 7,
          status: "pending",
          memory: { title: "预算学习", content: "核验事实" },
        },
      ],
      next: null,
    },
    "knowledge-archive/learningAudit": [],
  });
  await mount(client, { storage: true, memoryLearning: true });
  await press("知识");
  await press("实体与知识点");
  await screen.findByText(/预算项目/);
  fill("实体别名筛选", "预算");
  await waitFor(() =>
    expect(client.personaQuery).toHaveBeenCalledWith(
      "knowledge-archive",
      "listEntities",
      { limit: 100, alias: "预算" },
      expect.any(Object),
    ),
  );
  await press("归档来源");
  const confirmation = vi.spyOn(globalThis, "confirm").mockReturnValue(false);
  await press("遗忘来源");
  await waitFor(() => expect(confirmation).toHaveBeenCalled());
  expect(client.personaMutate).not.toHaveBeenCalled();
  confirmation.mockReturnValue(true);
  await press("遗忘来源");
  await mutation(client, "knowledge-archive", "forgetSource", { sourceId: "src1" });
  await press("学习提议");
  await screen.findByLabelText("学习决定原因：lp1");
  fill("学习决定原因：lp1", "原验收不一致");
  client.personaMutate.mockRejectedValueOnce(
    Object.assign(new Error("学习依据已失效"), { code: "CONFLICT" }),
  );
  await press("接受学习");
  await screen.findByText(/CONFLICT.*学习依据已失效/);
  await mutation(client, "knowledge-archive", "decideLearning", {
    proposalId: "lp1",
    expectedRevision: 7,
    decision: "accept",
    reason: "原验收不一致",
  });
});

test("domains update a goal with bounded progress and expose export metadata", async () => {
  const client = transport({
    "domains/directions.list": [
      { id: "d1", title: "年度方向", version: 4, parentId: null, managerId: null, archived: false },
    ],
    "domains/directions.goals": [
      {
        id: "g1",
        title: "季度目标",
        version: 2,
        state: "planned",
        progress: 0,
        waitReason: null,
        taskId: null,
        agentId: null,
      },
    ],
    "domains/export": {
      filename: "direction.docx",
      mimeType: "application/zip",
      bytes: { 0: 80, 1: 75 },
      sha256: "digest",
    },
  });
  await mount(client);
  await press("领域");
  await press("方向详情：年度方向");
  await screen.findByLabelText("目标进度（0-1）：季度目标");
  fill("目标进度（0-1）：季度目标", "2");
  expect(screen.getByRole("button", { name: "保存目标" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  fill("目标进度（0-1）：季度目标", "0.5");
  fill("关联待办：季度目标", "t1");
  await press("保存目标");
  await mutation(client, "domains", "directions.updateGoal", {
    id: "g1",
    expectedVersion: 2,
    progress: 0.5,
    taskId: "t1",
  });
  await press("生成导出文件");
  await screen.findByText(/direction.docx.*SHA256/);
});

test("books, tones and pages use typed fields and never claim health access", async () => {
  const client = transport({
    "domains/books.list": [{ id: "b1", title: "规则书一", kind: "rulebook", version: 2 }],
    "domains/books.rules": [],
    "domains/tones.list": [
      {
        id: "tone1",
        title: "正式语气",
        instruction: "简洁",
        guardrails: ["需本人确认"],
        confirmed: true,
        version: 3,
      },
    ],
    "domains/tones.bindings": [],
    "domains/pages.list": [
      {
        id: "pg1",
        title: "指标页",
        version: 4,
        status: "kept",
        paused: false,
        elements: [{ key: "metric", kind: "metric", label: "进度", value: 1 }],
      },
    ],
    "domains/pages.readings": [],
  });
  await mount(client);
  await press("领域");
  await press("事实与规则书");
  await press("打开书籍：规则书一");
  fill("规则正文", "需要证据");
  fill("规则优先级", "bad");
  expect(screen.getByRole("button", { name: "写入规则" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  fill("规则优先级", "2");
  await press("写入规则");
  await mutation(client, "domains", "books.writeRule", {
    bookId: "b1",
    text: "需要证据",
    roles: ["owner"],
    priority: 2,
  });
  await press("语气卡");
  await screen.findByLabelText("绑定目标 ID：正式语气");
  fill("绑定目标 ID：正式语气", "t1");
  await press("绑定语气卡");
  await mutation(client, "domains", "tones.bind", {
    level: "task",
    targetId: "t1",
    expectedVersion: 0,
    cardId: "tone1",
    cardVersion: 3,
  });
  await press("页面");
  await screen.findByLabelText("页面元素：指标页 / 进度");
  fill("页面元素：指标页 / 进度", "invalid");
  expect(screen.getByRole("button", { name: "保存页面内容" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  fill("页面元素：指标页 / 进度", "8");
  await press("记录指标读数");
  await mutation(client, "domains", "pages.writeReading", {
    pageId: "pg1",
    expectedVersion: 4,
    key: "metric",
    value: 8,
  });
  await screen.findByText(/页面导出缺少服务端/);
  await press("健康");
  await screen.findByText(/缺少明确健康授权绑定/);
  expect(
    client.personaQuery.mock.calls.some(
      ([m, op]) => m === "domains" && String(op).startsWith("health."),
    ),
  ).toBe(false);
});

test("recording edits preserve non-contiguous transcript citations and reject invalid timestamps", async () => {
  const client = transport({
    "personal-media/recordings.list": [
      {
        id: "rec1",
        title: "预算会议",
        state: "final",
        revision: 5,
        textRevision: 2,
        startedAt: "2026-12-12T00:00:00Z",
        bookmarks: [],
        speakers: [],
        finalLines: [
          { sequence: 3, text: "第一句" },
          { sequence: 9, text: "第二句" },
        ],
      },
    ],
    "personal-media/recordings.segments": [],
    "personal-media/minutes.list": [],
  });
  await mount(client);
  await press("录音与回顾");
  await press("录音详情：预算会议");
  fill("逐字稿（每行一段）", "修订第一句\n修订第二句");
  await press("保存逐字稿");
  await mutation(client, "personal-media", "recordings.edit_transcript", {
    id: "rec1",
    expectedRevision: 5,
    lines: [
      { sequence: 3, text: "修订第一句" },
      { sequence: 9, text: "修订第二句" },
    ],
  });
  fill("片段开始或书签位置（毫秒）", "bad");
  fill("书签标签", "要点");
  expect(screen.getByRole("button", { name: "添加书签" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  fill("片段开始或书签位置（毫秒）", "100");
  await press("添加书签");
  await mutation(client, "personal-media", "recordings.bookmark", {
    id: "rec1",
    expectedRevision: 5,
    positionMs: 100,
    label: "要点",
  });
  expect(screen.getByRole("button", { name: "自动转写" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
});

test("stored reviews, calls and subscriptions distinguish persistence from external effects", async () => {
  const errors = vi.spyOn(console, "error");
  const client = transport({
    "personal-media/reviews.list": [
      {
        id: "rev1",
        revision: 3,
        date: "2026-12-12",
        kind: "day",
        state: "draft",
        summary: "预算回顾",
        sources: [],
        gaps: [],
        blocks: [],
        actions: [],
      },
    ],
    "personal-media/rules.list": [],
    "personal-media/calls.list": [
      { id: "c1", title: "异常来电", state: "pending", attempts: 0, revision: 2 },
    ],
    "personal-media/subscriptions.list": [
      {
        id: "s1",
        sourceId: "budget",
        mode: "push",
        health: "healthy",
        enabled: true,
        revision: 4,
        failures: 0,
      },
    ],
    "personal-media/subscriptions.items": [],
    "personal-media/subscriptions.delivery_health": [],
  });
  await mount(client);
  await press("录音与回顾");
  await press("日周回顾");
  await screen.findByLabelText("回顾摘要：2026-12-12");
  fill("回顾摘要：2026-12-12", "核验后的回顾");
  await press("保存回顾");
  await mutation(client, "personal-media", "reviews.update", {
    id: "rev1",
    expectedRevision: 3,
    summary: "核验后的回顾",
  });
  expect(screen.getByRole("button", { name: "生成日回顾" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  await press("紧急来电");
  await screen.findByText(/异常来电/);
  expect(screen.getByRole("button", { name: "拨打来电" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  fill("来电规则 ID", "rule1");
  fill("最低严重度（0-10）", "11");
  expect(
    screen.getByRole("button", { name: "保存停用来电规则" }).getAttribute("aria-disabled"),
  ).toBe("true");
  fill("最低严重度（0-10）", "5");
  await press("保存停用来电规则");
  await mutation(client, "personal-media", "rules.create", {
    id: "rule1",
    enabled: false,
    minSeverity: 5,
  });
  await press("订阅");
  await screen.findByLabelText("推送条目标题：budget");
  fill("推送条目标题：budget", "预算更新");
  fill("推送条目正文：budget", "新条目");
  await press("推送条目入库");
  await mutation(client, "personal-media", "subscriptions.push", {
    id: "s1",
    items: [expect.objectContaining({ title: "预算更新", body: "新条目" })],
  });
  expect(screen.getByRole("button", { name: "投递订阅" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  expect(errors.mock.calls.some((args) => args.join(" ").includes("Unexpected text node"))).toBe(
    false,
  );
});

test("devices show original permission and cancel only the selected request", async () => {
  const client = transport({
    "device-tools/get": {
      requestId: "devreq1",
      agentId: "agent-original",
      deviceId: "mac1",
      permissionId: "perm1",
      deadline: Date.now() + 60000,
      revision: 2,
      state: "pending",
      call: { tool: "contacts.search" },
      result: { status: "canceled", reason: "设备已撤销" },
    },
  });
  const { openAgent } = await mount(client);
  await press("设备");
  fill("设备请求 ID", "devreq1");
  await press("查询设备请求");
  await press("查看原 Agent 权限请求");
  expect(openAgent).toHaveBeenCalledWith("agent-original");
  await press("取消设备请求");
  await mutation(client, "device-tools", "cancel", { id: "devreq1" });
  expect(screen.getByRole("button", { name: "批准设备执行" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
});

test("experience submits a structured form and creates an owner review without a fake external URL", async () => {
  const card = {
    id: "card1",
    title: "预算表单",
    revision: 2,
    kind: "form",
    values: {},
    fields: [{ id: "answer", label: "审批意见", kind: "text", required: true }],
  };
  const client = transport({
    "personal-experience/info": { mode: "live", canSend: false },
    "personal-experience/listCards": [card],
    "personal-experience/listReviews": [],
    "personal-experience/getReview": {
      id: "review1",
      title: "预算评审",
      sections: [],
      invites: [],
      comments: [],
      expiresAt: Date.now() + 86400000,
      revoked: false,
    },
  });
  client.personaMutate.mockImplementation(async (_module, op): Promise<PersonaJson> => {
    if (op === "createReview") return { id: "review1" };
    if (op === "createInvite") return { token: "one-time-invite" };
    return null;
  });
  await mount(client);
  await press("体验与分享");
  fill("卡片所属会话 ID", "agent-original");
  await press("读取会话卡片");
  await screen.findByLabelText("审批意见");
  expect(
    screen.getByRole("button", { name: "提交表单（仅服务内保存）" }).getAttribute("aria-disabled"),
  ).toBe("true");
  fill("审批意见", "依据附件确认");
  await press("提交表单（仅服务内保存）");
  await mutation(client, "personal-experience", "submitCard", {
    cardId: "card1",
    expectedRevision: 2,
    values: { answer: "依据附件确认" },
  });
  await press("加入评审快照");
  fill("外部评审标题", "预算评审");
  await press("创建一日评审快照");
  await mutation(client, "personal-experience", "createReview", {
    title: "预算评审",
    cardIds: ["card1"],
  });
  await screen.findByLabelText("邀请名称");
  fill("邀请名称", "财务审阅");
  fill("邀请密码（可选，至少8位）", "12345678");
  await press("创建评审邀请");
  await screen.findByText(/one-time-invite/);
  await mutation(client, "personal-experience", "createInvite", {
    reviewId: "review1",
    label: "财务审阅",
    permission: "read",
    password: "12345678",
  });
  await screen.findByText(/来源未配置外部评审地址/);
});

test("isolated demo stays local after entry and extensions do not pretend to execute", async () => {
  const { client } = await mount();
  await press("体验与分享");
  await press("进入隔离演示");
  const reads = client.personaQuery.mock.calls.length;
  await press("散步");
  await press("提交演示表单");
  await screen.findByText(/演示已提交.*未写入主机/);
  expect(client.personaQuery.mock.calls.length).toBe(reads);
  expect(client.personaMutate).not.toHaveBeenCalled();
  await press("扩展");
  expect(screen.getByRole("button", { name: "启动扩展" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
});

test("successful completion reloads the host revision and reopens that same entity", async () => {
  const client = transport();
  let current = todo;
  client.personaQuery.mockImplementation(async (_module, op) => {
    if (op === "listTodos") return [current];
    return [];
  });
  client.personaMutate.mockImplementation(async (_module, op) => {
    if (op === "completeTodo") current = { ...todo, state: "completed", revision: 4 };
    return current;
  });
  await mount(client);
  await press("查看待办：核对报告");
  await press("手动完成");
  await screen.findByText(/t1.*修订 4/);
  await press("重新打开");
  await mutation(client, "personal-tasks", "reopenTodo", { todoId: "t1", expectedRevision: 4 });
});

test("query failures and corrupt exports remain actionable without raw JSON", async () => {
  const client = transport({
    "domains/directions.list": [
      { id: "d1", title: "年度方向", version: 4, parentId: null, managerId: null, archived: false },
    ],
    "domains/directions.goals": [],
    "domains/export": {
      filename: "corrupt.docx",
      mimeType: "application/zip",
      bytes: { 1: 75 },
      sha256: "digest",
    },
  });
  await mount(client);
  await press("领域");
  await press("方向详情：年度方向");
  await press("生成导出文件");
  await screen.findByText(/corrupt.docx/);
  await press("下载导出文件");
  await screen.findByRole("alert");
  expect(screen.getByRole("alert").textContent).toMatch(/导出字节不完整/);
  client.personaQuery.mockRejectedValue(
    Object.assign(new Error("主机无法读取归档"), { code: "UNAVAILABLE" }),
  );
  await press("知识");
  await screen.findAllByText(/UNAVAILABLE.*主机无法读取归档/);
});

test("connector sync errors preserve configuration and manual capture uses structured drafts", async () => {
  const client = transport({
    "connector-runtime/list": [
      {
        connectorId: "mail1",
        kind: "mail",
        account: "me",
        enabled: true,
        credentialRef: "secret-ref",
        revision: 2,
        settings: { mailboxes: ["INBOX"] },
      },
    ],
  });
  await mount(client, { storage: true, mail: true, browserCapture: true });
  await press("来源");
  await press("编辑来源");
  expect((screen.getByLabelText("来源账户") as HTMLInputElement).value).toBe("me");
  client.personaMutate.mockRejectedValueOnce(
    Object.assign(new Error("主机凭据引用已失效"), { code: "FORBIDDEN" }),
  );
  await press("同步来源");
  await screen.findByText(/FORBIDDEN.*主机凭据引用已失效/);
  fill("采集网址", "https://example.com/budget");
  fill("采集标题", "预算资料");
  fill("引用原文", "预算证据");
  await press("提交采集到收件箱");
  await mutation(client, "connector-runtime", "submit", {
    drafts: [
      expect.objectContaining({
        url: "https://example.com/budget",
        title: "预算资料",
        quote: "预算证据",
      }),
    ],
  });
  await screen.findAllByText(/主机已返回操作结果/);
});

test("mesh registration saves only validated node metadata and selected pool membership", async () => {
  const pin = `sha256:${"a".repeat(64)}`;
  const client = transport({
    "execution-mesh/nodes": [
      {
        id: "node1",
        pin,
        pool: "pool1",
        platform: "linux",
        arch: "x64",
        version: "1.0",
        capacity: 2,
        quota: 100,
        heartbeatAt: Date.now(),
        revoked: false,
      },
    ],
  });
  await mount(client);
  await press("运行资源");
  fill("节点 ID", "node2");
  fill("资源池 ID", "pool1");
  fill("节点版本", "1.0");
  fill("节点证书 Pin（sha256:…）", pin);
  fill("并发容量", "bad");
  expect(screen.getByRole("button", { name: "注册节点元数据" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  fill("并发容量", "2");
  await press("注册节点元数据");
  await mutation(client, "execution-mesh", "registerNode", {
    id: "node2",
    pin,
    pool: "pool1",
    version: "1.0",
    capacity: 2,
  });
  await press("选作池成员");
  await press("保存资源池成员");
  await mutation(client, "execution-mesh", "registerPool", {
    id: "pool1",
    nodeIds: ["node1"],
    concurrency: 2,
    quota: 100,
  });
  expect(screen.getByRole("button", { name: "分配执行租约" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
});
