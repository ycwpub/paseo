/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Structured forms use non-memoized controls and entity-specific actions. */
import { useState } from "react";
import type {
  PersonalTodo,
  PersonalTaskPlan,
  PersonalTaskRun,
  PersonalTaskReview,
  PersonalTaskEvent,
} from "@getpaseo/protocol/personal-tasks";
import { usePersona, usePersonaAction, usePersonaQuery } from "./context";
import { Button, Card, Choices, Empty, Feedback, Input, Panel, Row, Text, styles } from "./ui";
import { requestKey } from "./rpc";

export interface PersonaConversation {
  id: string;
  title: string;
  pendingPermissionCount: number;
  /** Trusted original Assistant id from the Agent's labels; absent when the Agent is not a Persona child. */
  assistantId?: string;
}

interface QueryState<T> {
  data?: T;
  error: string;
  loading: boolean;
}

interface SuperviseRun {
  runId: string;
  todoId: string;
  agentId: string;
  status: string;
  updatedAt: string;
}

type PlanIdsSetter = (value: string[] | ((previous: string[]) => string[])) => void;

/** Normalize the host supervise result: object shape carries reviewableRuns, legacy arrays map to none. */
function reviewableRunsFrom(data: unknown): SuperviseRun[] {
  if (Array.isArray(data)) return [];
  if (
    data &&
    typeof data === "object" &&
    Array.isArray((data as { reviewableRuns?: unknown }).reviewableRuns)
  ) {
    return (data as { reviewableRuns: SuperviseRun[] }).reviewableRuns;
  }
  return [];
}

function matchesFilter(t: PersonalTodo, filter: string): boolean {
  if (filter === "all") return true;
  if (filter === "reminder") return !!t.reminderAt;
  if (filter === "someday") return t.someday === true;
  if (filter === "active") return !["completed", "canceled"].includes(t.state);
  return t.state === filter;
}

export function Tasks({
  openConversation,
  conversations = [],
}: {
  openConversation?: () => void;
  conversations?: PersonaConversation[];
}) {
  const [selected, setSelected] = useState("");
  const [planIds, setPlanIds] = useState<string[]>([]);
  const todos = usePersonaQuery<PersonalTodo[]>("personal-tasks", "listTodos");
  const plans = usePersonaQuery<PersonalTaskPlan[]>("personal-tasks", "listPlans");
  const items = todos.data ?? [];
  const selectedTodo = items.find((t) => t.id === selected);
  return (
    <>
      <AssistantPanel
        conversations={conversations}
        openConversation={openConversation}
        onSelectTodo={setSelected}
      />
      <TodoDock
        conversations={conversations}
        items={items}
        todos={todos}
        planIds={planIds}
        setPlanIds={setPlanIds}
        onSelectTodo={setSelected}
      />
      <ReminderPanel items={items} onSelectTodo={setSelected} />
      {selectedTodo && <TodoDetail key={selected} todo={selectedTodo} all={items} />}
      <PlansPanel items={items} plans={plans} planIds={planIds} setPlanIds={setPlanIds} />
    </>
  );
}

function AssistantPanel({
  conversations,
  openConversation,
  onSelectTodo,
}: {
  conversations: PersonaConversation[];
  openConversation?: () => void;
  onSelectTodo: (todoId: string) => void;
}) {
  const { openAgent, capabilities } = usePersona();
  const [conversationId, setConversationId] = useState("");
  const conversation =
    conversations.find((c) => c.id === conversationId) ??
    (conversationId ? undefined : conversations.find((c) => c.title === "主助手"));
  const supervise = usePersonaQuery<{ ownerId: string; reviewableRuns: SuperviseRun[] }>(
    "personal-tasks",
    "supervise",
  );
  const reviewableRuns = reviewableRunsFrom(supervise.data);
  return (
    <Panel title="主助手">
      <Text style={styles.text}>对话使用现有 Paseo Agent；待办、计划和执行记录共用下方实体。</Text>
      <Choices
        label="已有助手会话"
        value={conversation?.id ?? ""}
        values={conversations.map((c) => [c.id, c.title] as const)}
        onChange={setConversationId}
      />
      <Button disabled={!conversation} onPress={() => conversation && openAgent(conversation.id)}>
        打开主助手对话
      </Button>
      {conversation && (
        <Text style={styles.muted}>待审批权限 {conversation.pendingPermissionCount} 项</Text>
      )}
      <Button
        disabled={!conversation?.pendingPermissionCount}
        onPress={() => conversation && openAgent(conversation.id)}
      >
        处理原会话待审批权限
      </Button>
      {openConversation && <Button onPress={openConversation}>新建助手会话</Button>}
      <Text style={styles.muted}>权限请求仅在原 Agent 会话中批准，此处不创建重复审批。</Text>
      {!capabilities.taskExecution && (
        <Text style={styles.muted}>
          此主机未提供授权执行适配器，可管理待办与计划，不能启动执行。
        </Text>
      )}
      <Text style={styles.muted}>跨任务待你处理（supervise 聚合，复用原 Agent 权限镜像）</Text>
      <Feedback {...supervise} />
      <Empty count={reviewableRuns.length} />
      {reviewableRuns.map((run) => (
        <Row key={run.runId}>
          <Text style={styles.text}>
            {run.status} · 待办 {run.todoId} · 执行 {run.runId}
          </Text>
          <Button onPress={() => openAgent(run.agentId)}>打开执行 Agent</Button>
          <Button onPress={() => onSelectTodo(run.todoId)}>查看待办</Button>
        </Row>
      ))}
    </Panel>
  );
}

function TodoDock({
  conversations,
  items,
  todos,
  planIds,
  setPlanIds,
  onSelectTodo,
}: {
  conversations: PersonaConversation[];
  items: PersonalTodo[];
  todos: QueryState<PersonalTodo[]>;
  planIds: string[];
  setPlanIds: PlanIdsSetter;
  onSelectTodo: (todoId: string) => void;
}) {
  const action = usePersonaAction("personal-tasks");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState("normal");
  const [due, setDue] = useState("");
  const [reminder, setReminder] = useState("");
  const [someday, setSomeday] = useState("no");
  const [assistantId, setAssistantId] = useState("");
  const [filter, setFilter] = useState("all");
  const selectedConversation = conversations.find((c) => c.id === assistantId);
  const selectedAssistantId =
    assistantId && selectedConversation?.assistantId ? selectedConversation.assistantId : undefined;
  return (
    <Panel title="待办停靠区">
      <Input label="待办标题" value={title} onChange={setTitle} />
      <Input label="待办说明" value={description} onChange={setDescription} multiline />
      <Input label="截止时间（ISO，可选）" value={due} onChange={setDue} />
      <Input label="提醒时间（ISO，可选）" value={reminder} onChange={setReminder} />
      <Choices
        label="优先级"
        value={priority}
        onChange={setPriority}
        values={[
          ["low", "低"],
          ["normal", "普通"],
          ["high", "高"],
          ["urgent", "紧急"],
        ]}
      />
      <Choices
        label="Someday（暂不排期）"
        value={someday}
        onChange={setSomeday}
        values={[
          ["no", "否"],
          ["yes", "是"],
        ]}
      />
      <Choices
        label="选择助手（受信任选择，记录 assistantId）"
        value={assistantId}
        values={conversations.map((c) => [c.id, c.title] as const)}
        onChange={setAssistantId}
      />
      {assistantId !== "" && !selectedConversation?.assistantId && (
        <Text style={styles.muted}>
          所选会话没有可信 assistantId 标签，创建时不会伪造 assistantId。
        </Text>
      )}
      <Button
        disabled={!title.trim() || !action.available("createTodo")}
        onPress={() =>
          action.act(
            "createTodo",
            {
              title,
              description,
              priority,
              ...(due ? { dueAt: due } : {}),
              ...(reminder ? { reminderAt: reminder } : {}),
              ...(someday === "yes" ? { someday: true } : {}),
              ...(selectedAssistantId ? { assistantId: selectedAssistantId } : {}),
            },
            () => {
              setTitle("");
              setDescription("");
              setDue("");
              setReminder("");
              setSomeday("no");
            },
          )
        }
      >
        创建待办
      </Button>
      <Feedback {...todos} />
      <Feedback {...action} />
      <Choices
        label="待办筛选"
        value={filter}
        onChange={setFilter}
        values={[
          ["all", "全部"],
          ["active", "进行中"],
          ["review", "待验收"],
          ["completed", "已完成"],
          ["reminder", "有提醒"],
          ["someday", "Someday"],
        ]}
      />
      <Empty count={items.length} />
      {items
        .filter((t) => matchesFilter(t, filter))
        .map((t) => (
          <Card key={t.id}>
            <Text style={styles.text}>{t.title}</Text>
            <Text style={styles.muted}>
              {t.state} · {t.priority} · 修订 {t.revision}
              {t.blockedByDependencies ? " · 依赖未完成" : ""}
              {t.dueAt ? ` · 截止 ${t.dueAt}` : ""}
              {t.reminderAt ? ` · 提醒 ${t.reminderAt}` : ""}
              {t.someday ? " · Someday" : ""}
            </Text>
            <Row>
              <Button
                accessibilityLabel={`查看待办：${t.title}`}
                onPress={() => onSelectTodo(t.id)}
              >
                查看详情
              </Button>
              <Button
                variant={planIds.includes(t.id) ? "secondary" : "ghost"}
                onPress={() =>
                  setPlanIds((ids) =>
                    ids.includes(t.id) ? ids.filter((id) => id !== t.id) : [...ids, t.id],
                  )
                }
              >
                {planIds.includes(t.id) ? "移出计划" : "加入计划"}
              </Button>
            </Row>
          </Card>
        ))}
    </Panel>
  );
}

function ReminderPanel({
  items,
  onSelectTodo,
}: {
  items: PersonalTodo[];
  onSelectTodo: (todoId: string) => void;
}) {
  const action = usePersonaAction("personal-tasks");
  const [claimed, setClaimed] =
    useState<{ todoId: string; reminderAt: string; revision: number }[]>();
  return (
    <Panel title="提醒领取">
      <Text style={styles.muted}>
        提醒由服务端一次性认领（claimReminders）；到期未投递时这里能取回并核对，不伪造投递。
      </Text>
      <Button
        disabled={!action.available("claimReminders")}
        onPress={() =>
          action.act("claimReminders", { now: new Date().toISOString() }, (result) =>
            setClaimed(result as { todoId: string; reminderAt: string; revision: number }[]),
          )
        }
      >
        领取到期提醒
      </Button>
      <Empty count={claimed?.length ?? 0} />
      {(claimed ?? []).map((r) => (
        <Row key={`${r.todoId}-${r.reminderAt}`}>
          <Text style={styles.text}>
            {items.find((t) => t.id === r.todoId)?.title ?? r.todoId} · 提醒 {r.reminderAt} · 修订{" "}
            {r.revision}
          </Text>
          <Button onPress={() => onSelectTodo(r.todoId)}>查看待办</Button>
        </Row>
      ))}
      <Feedback {...action} />
    </Panel>
  );
}

function PlansPanel({
  items,
  plans,
  planIds,
  setPlanIds,
}: {
  items: PersonalTodo[];
  plans: QueryState<PersonalTaskPlan[]>;
  planIds: string[];
  setPlanIds: PlanIdsSetter;
}) {
  const action = usePersonaAction("personal-tasks");
  const [planTitle, setPlanTitle] = useState("");
  return (
    <Panel title="计划">
      <Input label="计划标题" value={planTitle} onChange={setPlanTitle} />
      <Text style={styles.muted}>
        已选择 {planIds.length} 项；发布后保存版本快照，启动时使用同一版本。
      </Text>
      <Button
        disabled={!planTitle.trim() || !planIds.length || !action.available("createPlan")}
        onPress={() =>
          action.act(
            "createPlan",
            {
              title: planTitle,
              items: items
                .filter((t) => planIds.includes(t.id))
                .map((t) => ({ todoId: t.id, expectedRevision: t.revision })),
            },
            () => {
              setPlanTitle("");
              setPlanIds([]);
            },
          )
        }
      >
        创建计划
      </Button>
      <Feedback {...plans} />
      {(plans.data ?? []).map((p) => (
        <PlanDetail key={p.id} plan={p} todos={items} />
      ))}
    </Panel>
  );
}
function TodoDetail({ todo, all }: { todo: PersonalTodo; all: PersonalTodo[] }) {
  const { openAgent } = usePersona();
  const action = usePersonaAction("personal-tasks");
  const [title, setTitle] = useState(todo.title);
  const [description, setDescription] = useState(todo.description ?? "");
  const [priority, setPriority] = useState<string>(todo.priority);
  const [dueAt, setDueAt] = useState(todo.dueAt ?? "");
  const [reminderAt, setReminderAt] = useState(todo.reminderAt ?? "");
  const [someday, setSomeday] = useState(todo.someday ? "yes" : "no");
  const [reason, setReason] = useState("");
  const [criterion, setCriterion] = useState("");
  const [evidenceIds, setEvidenceIds] = useState<string[]>([]);
  const [dependencyKind, setDependencyKind] = useState("after");
  const [dependency, setDependency] = useState("");
  function toggleEvidence(evidenceId: string) {
    setEvidenceIds((ids) =>
      ids.includes(evidenceId) ? ids.filter((id) => id !== evidenceId) : [...ids, evidenceId],
    );
  }
  const runs = usePersonaQuery<PersonalTaskRun[]>("personal-tasks", "listRuns", {
    todoId: todo.id,
    limit: 50,
  });
  const reviews = usePersonaQuery<PersonalTaskReview[]>("personal-tasks", "listReviews", {
    todoId: todo.id,
  });
  const events = usePersonaQuery<PersonalTaskEvent[]>("personal-tasks", "listEvents", {
    entityId: todo.id,
    limit: 50,
  });
  const target = { todoId: todo.id, expectedRevision: todo.revision };
  return (
    <Panel title="待办详情">
      <Text style={styles.muted}>
        {todo.id} · 修订 {todo.revision}
      </Text>
      <Input label="编辑待办标题" value={title} onChange={setTitle} />
      <Input label="编辑待办说明" value={description} onChange={setDescription} multiline />
      <Choices
        label="编辑优先级"
        value={priority}
        onChange={setPriority}
        values={[
          ["low", "低"],
          ["normal", "普通"],
          ["high", "高"],
          ["urgent", "紧急"],
        ]}
      />
      <Input label="编辑截止时间（ISO，留空清除）" value={dueAt} onChange={setDueAt} />
      <Input label="编辑提醒时间（ISO，留空清除）" value={reminderAt} onChange={setReminderAt} />
      <Choices
        label="编辑 Someday"
        value={someday}
        onChange={setSomeday}
        values={[
          ["no", "否"],
          ["yes", "是"],
        ]}
      />
      <Row>
        <Button
          disabled={!title.trim() || !action.available("updateTodo")}
          onPress={() =>
            action.act("updateTodo", {
              ...target,
              patch: {
                title,
                description,
                priority,
                dueAt: dueAt || null,
                reminderAt: reminderAt || null,
                someday: someday === "yes",
              },
            })
          }
        >
          保存待办
        </Button>
        <Button
          disabled={!action.available(todo.state === "completed" ? "reopenTodo" : "completeTodo")}
          onPress={() =>
            action.act(todo.state === "completed" ? "reopenTodo" : "completeTodo", target)
          }
        >
          {todo.state === "completed" ? "重新打开" : "手动完成"}
        </Button>
        <Button
          disabled={
            todo.blockedByDependencies ||
            !action.available("launch") ||
            !["draft", "ready"].includes(todo.state)
          }
          onPress={() =>
            action.act("launch", {
              ...target,
              idempotencyKey: requestKey("launch"),
            })
          }
        >
          启动执行
        </Button>
      </Row>
      <Text style={styles.muted}>依赖关系</Text>
      {todo.dependencies.map((d) => (
        <Row key={`${d.kind}-${d.todoId}`}>
          <Text style={styles.text}>
            {d.kind === "after" ? "等待" : "属于"}：
            {all.find((t) => t.id === d.todoId)?.title ?? d.todoId}
          </Text>
          <Button
            disabled={!action.available("setDependencies")}
            onPress={() =>
              action.act("setDependencies", {
                ...target,
                dependencies: todo.dependencies.filter((x) => x !== d),
              })
            }
          >
            移除依赖
          </Button>
        </Row>
      ))}
      <Choices
        label="依赖类型"
        value={dependencyKind}
        onChange={setDependencyKind}
        values={[
          ["after", "前置完成"],
          ["part_of", "父任务"],
        ]}
      />
      <Choices
        label="选择依赖待办"
        value={dependency}
        onChange={setDependency}
        values={all.filter((t) => t.id !== todo.id).map((t) => [t.id, t.title] as const)}
      />
      <Button
        disabled={!dependency || !action.available("setDependencies")}
        onPress={() =>
          action.act("setDependencies", {
            ...target,
            dependencies: [
              ...todo.dependencies.filter((d) => d.todoId !== dependency),
              { kind: dependencyKind, todoId: dependency },
            ],
          })
        }
      >
        保存依赖
      </Button>
      <Input label="验收或控制原因" value={reason} onChange={setReason} multiline />
      <Input label="验收标准" value={criterion} onChange={setCriterion} />
      <Text style={styles.muted}>从原执行记录选择验收证据。执行成功不等于验收通过。</Text>
      <Row>
        {(
          [
            ["rework", "返工"],
            ["park", "暂挂"],
            ["takeover", "接管"],
            ["cancel", "取消任务"],
          ] as const
        ).map(([op, label]) => (
          <Button
            key={op}
            disabled={!reason.trim() || !action.available(op)}
            onPress={() => action.act(op, { ...target, reason })}
          >
            {label}
          </Button>
        ))}
      </Row>
      <Feedback {...action} />
      <Feedback {...runs} />
      {(runs.data ?? []).map((run) => (
        <Card key={run.id}>
          <Text style={styles.text}>
            执行 {run.id} · {run.status}
          </Text>
          <Text style={styles.text}>{run.summary ?? "暂无执行摘要"}</Text>
          {run.error && <Text style={styles.error}>{run.error}</Text>}
          <Button onPress={() => openAgent(run.agentId)}>打开原 Agent 与待审批权限</Button>
          {run.evidence.map((e) => (
            <Card key={e.id}>
              <Text style={styles.text}>
                {e.id} · {e.kind}：{e.description}
                {e.uri ? ` (${e.uri})` : ""}
              </Text>
              <Button
                accessibilityLabel={`选择验收证据：${e.id}`}
                variant={evidenceIds.includes(e.id) ? "secondary" : "ghost"}
                onPress={() => toggleEvidence(e.id)}
              >
                {evidenceIds.includes(e.id) ? "取消验收证据" : "选作验收证据"}
              </Button>
            </Card>
          ))}
          <Row>
            <Button
              disabled={!action.available("recover")}
              onPress={() => action.act("recover", { runId: run.id })}
            >
              恢复执行状态
            </Button>
            <Button
              disabled={
                !criterion.trim() ||
                !run.evidence.some((e) => evidenceIds.includes(e.id)) ||
                todo.state !== "review" ||
                todo.activeRunId !== run.id ||
                !action.available("review") ||
                run.status !== "succeeded"
              }
              onPress={() =>
                action.act("review", {
                  ...target,
                  runId: run.id,
                  decision: "accept",
                  reason: reason || undefined,
                  acceptance: [
                    {
                      criterion,
                      passed: true,
                      evidenceIds: run.evidence
                        .filter((e) => evidenceIds.includes(e.id))
                        .map((e) => e.id),
                    },
                  ],
                })
              }
            >
              通过验收
            </Button>
          </Row>
        </Card>
      ))}
      <Feedback {...reviews} />
      {(reviews.data ?? []).map((r) => (
        <Text key={r.id} style={styles.text}>
          验收 {r.decision}：{r.reason ?? "无备注"} · {r.at}
        </Text>
      ))}
      <Feedback {...events} />
      {(events.data ?? []).map((e) => (
        <Text key={e.sequence} style={styles.muted}>
          {e.at} · {e.kind} · 修订 {e.revision}
        </Text>
      ))}
    </Panel>
  );
}
function PlanDetail({ plan, todos }: { plan: PersonalTaskPlan; todos: PersonalTodo[] }) {
  const [title, setTitle] = useState(plan.title);
  const action = usePersonaAction("personal-tasks");
  const target = { planId: plan.id, expectedRevision: plan.revision };
  return (
    <Card>
      <Text style={styles.text}>
        {plan.title} · {plan.state} · 版本 {plan.version}
      </Text>
      {plan.items.map((i) => (
        <Text key={i.todoId} style={styles.muted}>
          {todos.find((t) => t.id === i.todoId)?.title ?? i.todoId} · 修订 {i.expectedRevision}
        </Text>
      ))}
      <Input label={`修改计划：${plan.title}`} value={title} onChange={setTitle} />
      <Row>
        <Button
          disabled={!title.trim() || plan.state !== "draft" || !action.available("editPlan")}
          onPress={() => action.act("editPlan", { ...target, title, items: plan.items })}
        >
          保存计划
        </Button>
        <Button
          disabled={plan.state !== "draft" || !action.available("publishPlan")}
          onPress={() => action.act("publishPlan", target)}
        >
          发布计划
        </Button>
        <Button
          disabled={plan.state !== "published" || !action.available("launchPlan")}
          onPress={() =>
            action.act("launchPlan", {
              planId: plan.id,
              version: plan.version,
              idempotencyKey: requestKey("plan"),
            })
          }
        >
          启动计划
        </Button>
      </Row>
      <Feedback {...action} />
    </Card>
  );
}
