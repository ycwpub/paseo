/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Structured forms use non-memoized controls and entity-specific actions. */
import { useState } from "react";
import { Health } from "./health";
import type {
  Book,
  Direction,
  Goal,
  Fact,
  Rule,
  Tone,
  ToneBinding,
  ToneResolution,
  Page,
  PageReading,
  PromptContext,
  AuthorityReport,
  RoutineRunResult,
  PageWatchState,
} from "@getpaseo/protocol/personal-domains";
import { usePersonaAction, usePersonaQuery } from "./context";
import {
  Button,
  Card,
  Choices,
  Empty,
  Feedback,
  Input,
  Panel,
  Row,
  Text,
  styles,
  confirmRemove,
} from "./ui";
import { decodeExportBytes, errorMessage, requestKey } from "./rpc";
import { CursorControls } from "./pagination";
export function Domains() {
  const [tab, setTab] = useState("directions");
  return (
    <>
      <Panel title="个人领域">
        <Choices
          label="领域类型"
          value={tab}
          onChange={setTab}
          values={[
            ["directions", "方向与目标"],
            ["books", "事实与规则书"],
            ["tones", "语气卡"],
            ["pages", "页面"],
            ["health", "健康"],
            ["context", "上下文预览"],
            ["authority", "权威校验"],
            ["watch", "页面监控"],
          ]}
        />
      </Panel>
      {tab === "directions" && <Directions />}
      {tab === "books" && <Books />}
      {tab === "tones" && <Tones />}
      {tab === "pages" && <Pages />}
      {tab === "health" && <Health />}
      {tab === "context" && <ContextPreview />}
      {tab === "authority" && <AuthorityPreview />}
      {tab === "watch" && <WatchPreview />}
    </>
  );
}
function Directions() {
  const list = usePersonaQuery<Direction[]>("domains", "directions.list");
  const action = usePersonaAction("domains");
  const [title, setTitle] = useState("");
  const [parent, setParent] = useState("");
  const [manager, setManager] = useState("");
  const [selected, setSelected] = useState("");
  return (
    <Panel title="方向树">
      <Input label="方向标题" value={title} onChange={setTitle} />
      <Choices
        label="上级方向"
        value={parent}
        values={[["", "根方向"], ...(list.data ?? []).map((d) => [d.id, d.title] as const)]}
        onChange={setParent}
      />
      <Input label="方向负责人 ID（可选）" value={manager} onChange={setManager} />
      <Button
        disabled={!title.trim() || !action.available("directions.create")}
        onPress={() =>
          action.act(
            "directions.create",
            {
              id: requestKey("direction"),
              expectedVersion: 0,
              title,
              parentId: parent || null,
              managerId: manager || null,
              archived: false,
            },
            () => setTitle(""),
          )
        }
      >
        创建方向
      </Button>
      <Feedback {...action} />
      <Feedback {...list} />
      <Empty count={list.data?.length ?? 0} />
      {(list.data ?? []).map((d) => (
        <Card key={d.id}>
          <Text style={styles.text}>
            {d.title}
            {d.archived ? "（已归档）" : ""}
          </Text>
          <Text style={styles.muted}>
            上级 {list.data?.find((p) => p.id === d.parentId)?.title ?? "根"} · 负责人{" "}
            {d.managerId ?? "未指定"}
          </Text>
          <Button onPress={() => setSelected(d.id)}>方向详情：{d.title}</Button>
        </Card>
      ))}
      {list.data?.find((d) => d.id === selected) && (
        <DirectionDetail key={selected} direction={list.data.find((d) => d.id === selected)!} />
      )}
    </Panel>
  );
}
function DirectionDetail({ direction: d }: { direction: Direction }) {
  const goals = usePersonaQuery<Goal[]>("domains", "directions.goals", {
    directionId: d.id,
  });
  const action = usePersonaAction("domains");
  const [title, setTitle] = useState(d.title);
  const [goalTitle, setGoalTitle] = useState("");
  const [manager, setManager] = useState(d.managerId ?? "");
  const mutation = { id: d.id, expectedVersion: d.version };
  return (
    <Card>
      <Input label="修改方向标题" value={title} onChange={setTitle} />
      <Input label="接任负责人 ID" value={manager} onChange={setManager} />
      <Row>
        <Button
          disabled={!title.trim() || !action.available("directions.update")}
          onPress={() => action.act("directions.update", { ...mutation, title })}
        >
          保存方向
        </Button>
        <Button
          disabled={!manager.trim() || !action.available("directions.succeed")}
          onPress={() =>
            action.act("directions.succeed", {
              ...mutation,
              managerId: manager,
            })
          }
        >
          负责人交接
        </Button>
        <Button
          disabled={!action.available("directions.update")}
          onPress={() =>
            action.act("directions.update", {
              ...mutation,
              archived: !d.archived,
            })
          }
        >
          {d.archived ? "恢复方向" : "归档方向"}
        </Button>
        <Button
          disabled={!action.available("directions.remove")}
          onPress={() => confirmRemove("删除方向", () => action.act("directions.remove", mutation))}
        >
          删除方向
        </Button>
      </Row>
      <Input label="目标标题" value={goalTitle} onChange={setGoalTitle} />
      <Button
        disabled={!goalTitle.trim() || !action.available("directions.createGoal")}
        onPress={() =>
          action.act(
            "directions.createGoal",
            {
              id: requestKey("goal"),
              expectedVersion: 0,
              directionId: d.id,
              title: goalTitle,
              taskId: null,
              agentId: null,
              managerId: d.managerId,
              state: "planned",
              progress: 0,
              waitReason: null,
            },
            () => setGoalTitle(""),
          )
        }
      >
        创建目标
      </Button>
      <Feedback {...goals} />
      {(goals.data ?? []).map((g) => (
        <GoalDetail key={g.id} goal={g} />
      ))}
      <Feedback {...action} />
      <Export source="direction" id={d.id} />
    </Card>
  );
}
function GoalDetail({ goal: g }: { goal: Goal }) {
  const action = usePersonaAction("domains");
  const [progress, setProgress] = useState(String(g.progress));
  const [waitReason, setWaitReason] = useState(g.waitReason ?? "");
  const [task, setTask] = useState(g.taskId ?? "");
  const [agent, setAgent] = useState(g.agentId ?? "");
  return (
    <Card>
      <Text style={styles.text}>
        {g.title} · {g.state} · {Math.round(g.progress * 100)}%
      </Text>
      <Input label={`目标进度（0-1）：${g.title}`} value={progress} onChange={setProgress} />
      <Input label={`等待原因：${g.title}`} value={waitReason} onChange={setWaitReason} />
      <Input label={`关联待办：${g.title}`} value={task} onChange={setTask} />
      <Input label={`关联 Agent：${g.title}`} value={agent} onChange={setAgent} />
      <Row>
        <Button
          disabled={
            !progress.trim() ||
            !Number.isFinite(Number(progress)) ||
            Number(progress) < 0 ||
            Number(progress) > 1 ||
            !action.available("directions.updateGoal")
          }
          onPress={() =>
            action.act("directions.updateGoal", {
              id: g.id,
              expectedVersion: g.version,
              progress: Number(progress),
              waitReason: waitReason || null,
              taskId: task || null,
              agentId: agent || null,
            })
          }
        >
          保存目标
        </Button>
        <Button
          disabled={!action.available("directions.updateGoal")}
          onPress={() =>
            action.act("directions.updateGoal", {
              id: g.id,
              expectedVersion: g.version,
              state: "completed",
              progress: 1,
            })
          }
        >
          完成目标
        </Button>
        <Button
          disabled={!action.available("directions.removeGoal")}
          onPress={() =>
            confirmRemove("删除目标", () =>
              action.act("directions.removeGoal", {
                id: g.id,
                expectedVersion: g.version,
              }),
            )
          }
        >
          删除目标
        </Button>
      </Row>
      <Feedback {...action} />
    </Card>
  );
}
function Books() {
  const list = usePersonaQuery<Book[]>("domains", "books.list");
  const action = usePersonaAction("domains");
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState("factbook");
  const [selected, setSelected] = useState("");
  return (
    <Panel title="事实与规则书">
      <Input label="书籍标题" value={title} onChange={setTitle} />
      <Choices
        label="书籍类型"
        value={kind}
        values={[
          ["factbook", "事实书"],
          ["rulebook", "规则书"],
        ]}
        onChange={setKind}
      />
      <Button
        disabled={!title.trim() || !action.available("books.create")}
        onPress={() =>
          action.act(
            "books.create",
            {
              id: requestKey("book"),
              expectedVersion: 0,
              title,
              kind,
              selfWrite: false,
            },
            () => setTitle(""),
          )
        }
      >
        创建书籍
      </Button>
      <Feedback {...action} />
      <Feedback {...list} />
      {(list.data ?? []).map((b) => (
        <Card key={b.id}>
          <Text style={styles.text}>
            {b.title} · {b.kind}
          </Text>
          <Button onPress={() => setSelected(b.id)}>打开书籍：{b.title}</Button>
        </Card>
      ))}
      {list.data?.find((b) => b.id === selected) && (
        <BookDetail key={selected} book={list.data.find((b) => b.id === selected)!} />
      )}
    </Panel>
  );
}
function BookDetail({ book: b }: { book: Book }) {
  const facts = usePersonaQuery<Fact[]>(
    "domains",
    "books.facts",
    { bookId: b.id },
    b.kind === "factbook",
  );
  const rules = usePersonaQuery<Rule[]>(
    "domains",
    "books.rules",
    { bookId: b.id },
    b.kind === "rulebook",
  );
  const action = usePersonaAction("domains");
  const [title, setTitle] = useState(b.title);
  const [text, setText] = useState("");
  const [slot, setSlot] = useState("");
  const [roles, setRoles] = useState("owner");
  const [priority, setPriority] = useState("0");
  return (
    <Card>
      <Input label="修改书籍标题" value={title} onChange={setTitle} />
      <Row>
        <Button
          disabled={!title.trim() || !action.available("books.update")}
          onPress={() =>
            action.act("books.update", {
              id: b.id,
              expectedVersion: b.version,
              title,
            })
          }
        >
          保存书籍
        </Button>
        <Button
          disabled={!action.available("books.remove")}
          onPress={() =>
            confirmRemove("删除书籍", () =>
              action.act("books.remove", {
                id: b.id,
                expectedVersion: b.version,
              }),
            )
          }
        >
          删除书籍
        </Button>
      </Row>
      <Input
        label={b.kind === "factbook" ? "事实内容" : "规则正文"}
        value={text}
        onChange={setText}
        multiline
      />
      {b.kind === "factbook" ? (
        <Input label="事实槽位" value={slot} onChange={setSlot} />
      ) : (
        <>
          <Input label="规则角色（逗号分隔）" value={roles} onChange={setRoles} />
          <Input label="规则优先级" value={priority} onChange={setPriority} />
        </>
      )}
      <Button
        disabled={
          !text.trim() ||
          (b.kind === "factbook" ? !slot.trim() : !roles.trim()) ||
          (b.kind === "rulebook" && (!priority.trim() || !Number.isInteger(Number(priority)))) ||
          !action.available(b.kind === "factbook" ? "books.writeFact" : "books.writeRule")
        }
        onPress={() =>
          action.act(
            b.kind === "factbook" ? "books.writeFact" : "books.writeRule",
            b.kind === "factbook"
              ? {
                  id: requestKey("fact"),
                  expectedVersion: 0,
                  bookId: b.id,
                  slot,
                  value: { type: "text", value: text },
                  validFrom: new Date().toISOString(),
                  expiresAt: null,
                  supersedesId: null,
                }
              : {
                  id: requestKey("rule"),
                  expectedVersion: 0,
                  bookId: b.id,
                  text,
                  roles: roles
                    .split(",")
                    .map((r) => r.trim())
                    .filter(Boolean),
                  priority: Number(priority),
                  reviewAt: null,
                  expiresAt: null,
                },
            () => setText(""),
          )
        }
      >
        {b.kind === "factbook" ? "写入事实" : "写入规则"}
      </Button>
      <Feedback {...facts} />
      <Feedback {...rules} />
      {(facts.data ?? []).map((f) => (
        <Card key={f.id}>
          <Text style={styles.text}>
            {f.slot}：{String(f.value.value)}
          </Text>
          <Text style={styles.muted}>
            有效期 {f.validFrom} 至 {f.expiresAt ?? "无限"} · {f.withdrawn ? "已撤回" : "有效"}
          </Text>
          <Button
            disabled={f.withdrawn || !action.available("books.withdrawFact")}
            onPress={() =>
              action.act("books.withdrawFact", {
                id: f.id,
                expectedVersion: f.version,
              })
            }
          >
            撤回事实
          </Button>
        </Card>
      ))}
      {(rules.data ?? []).map((r) => (
        <RuleDetail key={r.id} rule={r} />
      ))}
      <Feedback {...action} />
      <Export source="book" id={b.id} />
    </Card>
  );
}
function RuleDetail({ rule: r }: { rule: Rule }) {
  const [text, setText] = useState(r.text);
  const action = usePersonaAction("domains");
  return (
    <Card>
      <Text style={styles.muted}>
        角色 {r.roles.join("、")} · 优先级 {r.priority} · 版本 {r.version}
      </Text>
      <Input label={`修改规则：${r.id}`} value={text} onChange={setText} multiline />
      <Row>
        <Button
          disabled={!text.trim() || !action.available("books.updateRule")}
          onPress={() =>
            action.act("books.updateRule", {
              id: r.id,
              expectedVersion: r.version,
              text,
            })
          }
        >
          保存规则
        </Button>
        <Button
          disabled={!action.available("books.removeRule")}
          onPress={() =>
            action.act("books.removeRule", {
              id: r.id,
              expectedVersion: r.version,
            })
          }
        >
          撤回规则
        </Button>
      </Row>
      <Feedback {...action} />
    </Card>
  );
}
function Tones() {
  const list = usePersonaQuery<Tone[]>("domains", "tones.list");
  const action = usePersonaAction("domains");
  const [title, setTitle] = useState("");
  const [instruction, setInstruction] = useState("");
  const [guardrails, setGuardrails] = useState("");
  return (
    <Panel title="语气卡">
      <Input label="语气卡标题" value={title} onChange={setTitle} />
      <Input label="语气指令" value={instruction} onChange={setInstruction} multiline />
      <Input label="护栏（每行一条）" value={guardrails} onChange={setGuardrails} multiline />
      <Button
        disabled={
          !title.trim() ||
          !instruction.trim() ||
          !guardrails.trim() ||
          !action.available("tones.create")
        }
        onPress={() =>
          action.act(
            "tones.create",
            {
              id: requestKey("tone"),
              expectedVersion: 0,
              title,
              instruction,
              guardrails: guardrails
                .split("\n")
                .map((s) => s.trim())
                .filter(Boolean),
              confirmed: false,
            },
            () => setTitle(""),
          )
        }
      >
        创建语气卡
      </Button>
      <Feedback {...list} />
      <Feedback {...action} />
      {(list.data ?? []).map((t) => (
        <ToneDetail key={t.id} tone={t} />
      ))}
    </Panel>
  );
}
function ToneDetail({ tone: t }: { tone: Tone }) {
  const [instruction, setInstruction] = useState(t.instruction);
  const [level, setLevel] = useState("task");
  const [targetId, setTargetId] = useState("");
  const action = usePersonaAction("domains");
  const bindings = usePersonaQuery<ToneBinding[]>("domains", "tones.bindings");
  const binding = bindings.data?.find((b) => b.level === level && b.targetId === targetId);
  return (
    <Card>
      <Text style={styles.text}>
        {t.title} · {t.confirmed ? "已确认" : "未确认"}
      </Text>
      <Input
        label={`编辑语气：${t.title}`}
        value={instruction}
        onChange={setInstruction}
        multiline
      />
      {t.guardrails.map((g) => (
        <Text key={g} style={styles.muted}>
          护栏：{g}
        </Text>
      ))}
      <Row>
        <Button
          disabled={!instruction.trim() || !action.available("tones.update")}
          onPress={() =>
            action.act("tones.update", {
              id: t.id,
              expectedVersion: t.version,
              instruction,
            })
          }
        >
          保存语气
        </Button>
        <Button
          disabled={!action.available("tones.update")}
          onPress={() =>
            action.act("tones.update", {
              id: t.id,
              expectedVersion: t.version,
              confirmed: true,
            })
          }
        >
          确认语气卡
        </Button>
        <Button
          disabled={!action.available("tones.remove")}
          onPress={() =>
            confirmRemove("删除语气卡", () =>
              action.act("tones.remove", {
                id: t.id,
                expectedVersion: t.version,
              }),
            )
          }
        >
          删除语气卡
        </Button>
      </Row>
      <Choices
        label="绑定层级"
        value={level}
        values={[
          ["task", "待办"],
          ["direction", "方向"],
          ["agent", "Agent"],
        ]}
        onChange={setLevel}
      />
      <Input label={`绑定目标 ID：${t.title}`} value={targetId} onChange={setTargetId} />
      <Row>
        <Button
          disabled={
            !t.confirmed ||
            !targetId.trim() ||
            bindings.loading ||
            !!bindings.error ||
            !action.available("tones.bind")
          }
          onPress={() =>
            action.act("tones.bind", {
              level,
              targetId,
              expectedVersion: binding?.version ?? 0,
              cardId: t.id,
              cardVersion: t.version,
            })
          }
        >
          绑定语气卡
        </Button>
        <Button
          disabled={!binding || !action.available("tones.unbind")}
          onPress={() =>
            action.act("tones.unbind", {
              level,
              targetId,
              expectedVersion: binding!.version,
            })
          }
        >
          解除语气绑定
        </Button>
      </Row>
      {(bindings.data ?? [])
        .filter((b) => b.cardId === t.id)
        .map((b) => (
          <Text key={`${b.level}-${b.targetId}`} style={styles.muted}>
            {b.level}/{b.targetId} · 绑定版本 {b.version}
          </Text>
        ))}
      <Feedback {...bindings} />
      <Feedback {...action} />
      <Export source="tone" id={t.id} />
    </Card>
  );
}
function Pages() {
  const list = usePersonaQuery<Page[]>("domains", "pages.list");
  const action = usePersonaAction("domains");
  const [title, setTitle] = useState("");
  const [label, setLabel] = useState("");
  const [kind, setKind] = useState("text");
  const [value, setValue] = useState("");
  return (
    <Panel title="个人页面">
      <Input label="页面标题" value={title} onChange={setTitle} />
      <Input label="页面元素标签" value={label} onChange={setLabel} />
      <Choices
        label="元素类型"
        value={kind}
        values={[
          ["text", "文本"],
          ["metric", "指标"],
        ]}
        onChange={setKind}
      />
      <Input label="页面初始内容" value={value} onChange={setValue} />
      <Button
        disabled={
          !title.trim() ||
          !label.trim() ||
          (kind === "metric" && !Number.isFinite(Number(value))) ||
          !action.available("pages.create")
        }
        onPress={() =>
          action.act(
            "pages.create",
            {
              id: requestKey("page"),
              expectedVersion: 0,
              title,
              elements: [
                {
                  key: "main",
                  kind,
                  label,
                  value: kind === "metric" ? Number(value) : value,
                },
              ],
              watch: null,
            },
            () => setTitle(""),
          )
        }
      >
        创建页面
      </Button>
      <Feedback {...action} />
      <Feedback {...list} />
      {(list.data ?? []).map((p) => (
        <PageDetail key={p.id} page={p} />
      ))}
    </Panel>
  );
}
// oxlint-disable-next-line complexity -- Page edits, history selection and keyset reads have independent guards.
function PageDetail({ page: p }: { page: Page }) {
  const action = usePersonaAction("domains");
  const [afterReadingId, setAfterReading] = useState<string>();
  const [showHistory, setShowHistory] = useState(false);
  const history = usePersonaQuery<Pick<Page, "version" | "title" | "elements" | "watch">[]>(
    "domains",
    "pages.history",
    { id: p.id },
    showHistory,
  );
  const readings = usePersonaQuery<PageReading[]>("domains", "pages.readings", {
    id: p.id,
    limit: 50,
    ...(afterReadingId ? { afterReadingId } : {}),
  });
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(p.elements.map((e) => [e.key, String(e.value)])),
  );
  const [readingKey, setReadingKey] = useState(
    p.elements.find((e) => e.kind === "metric")?.key ?? "",
  );
  const [routine, setRoutine] = useState(p.routineId ?? "");
  const [restoreVersion, setRestoreVersion] = useState("");
  const [watchOperator, setWatchOperator] = useState<string>(p.watch?.operator ?? "gt");
  const [watchThreshold, setWatchThreshold] = useState(String(p.watch?.threshold ?? 0));
  const [watchCooldown, setWatchCooldown] = useState(String(p.watch?.cooldownSeconds ?? 60));
  const target = { id: p.id, expectedVersion: p.version };
  const element = p.elements.find((e) => e.key === readingKey);
  const value = values[readingKey] ?? "";
  const alerts = usePersonaQuery<
    { sequence: number; pageId: string; readingId: string; at: string; kind: "page.alert" }[]
  >("domains", "pages.alerts", { id: p.id });
  const latestReading = (readings.data ?? []).at(-1);
  const [runResult, setRunResult] = useState<RoutineRunResult>();
  return (
    <Card>
      <Text style={styles.text}>
        {p.title} · {p.status} · 版本 {p.version}
        {p.paused ? " · 暂停" : ""}
      </Text>
      {p.elements.map((e) => (
        <Text key={e.key} style={styles.text}>
          {e.label}：{e.value}
        </Text>
      ))}
      {p.elements.map((e) => (
        <Input
          key={e.key}
          label={`页面元素：${p.title} / ${e.label}`}
          value={values[e.key] ?? String(e.value)}
          onChange={(v) => setValues((old) => ({ ...old, [e.key]: v }))}
        />
      ))}
      <Row>
        <Button
          disabled={
            !p.elements.length ||
            p.elements.some(
              (e) =>
                e.kind === "metric" &&
                (!(values[e.key] ?? "").trim() || !Number.isFinite(Number(values[e.key]))),
            ) ||
            !action.available("pages.patch")
          }
          onPress={() =>
            action.act("pages.patch", {
              ...target,
              elements: p.elements.map((e) => ({
                key: e.key,
                value: e.kind === "metric" ? Number(values[e.key]) : values[e.key],
              })),
            })
          }
        >
          保存页面内容
        </Button>
        <Button
          disabled={p.status === "kept" || !action.available("pages.keep")}
          onPress={() => action.act("pages.keep", target)}
        >
          保留页面
        </Button>
        <Button
          disabled={!action.available("pages.pause")}
          onPress={() => action.act("pages.pause", { ...target, paused: !p.paused })}
        >
          {p.paused ? "恢复页面" : "暂停页面"}
        </Button>
        <Button
          disabled={!action.available("pages.remove")}
          onPress={() => confirmRemove("删除页面", () => action.act("pages.remove", target))}
        >
          删除页面
        </Button>
      </Row>
      <Input
        label={`恢复历史版本：${p.title}`}
        value={restoreVersion}
        onChange={setRestoreVersion}
      />
      <Button onPress={() => setShowHistory((v) => !v)}>
        {showHistory ? "收起页面历史" : "读取页面完整历史"}
      </Button>
      {showHistory && (
        <>
          <Feedback {...history} />
          {(history.data ?? []).map((revision) => (
            <Card key={revision.version}>
              <Text style={styles.text}>
                {revision.title} · 版本 {revision.version}
              </Text>
              {revision.elements.map((e) => (
                <Text key={e.key} style={styles.muted}>
                  {e.label}：{e.value}
                </Text>
              ))}
              <Button onPress={() => setRestoreVersion(String(revision.version))}>
                选择恢复版本：{revision.version}
              </Button>
            </Card>
          ))}
        </>
      )}
      <Button
        disabled={
          !Number.isInteger(Number(restoreVersion)) ||
          Number(restoreVersion) < 1 ||
          !action.available("pages.restore")
        }
        onPress={() =>
          action.act("pages.restore", {
            ...target,
            restoreVersion: Number(restoreVersion),
          })
        }
      >
        恢复历史页面
      </Button>
      <Input label={`页面例程 ID：${p.title}`} value={routine} onChange={setRoutine} />
      <Choices
        label={`读数指标：${p.title}`}
        value={readingKey}
        values={p.elements.filter((e) => e.kind === "metric").map((e) => [e.key, e.label] as const)}
        onChange={setReadingKey}
      />
      <Button
        disabled={!action.available("pages.bindRoutine")}
        onPress={() =>
          action.act("pages.bindRoutine", {
            ...target,
            routineId: routine || null,
          })
        }
      >
        保存例程绑定
      </Button>
      <Button
        disabled={
          !element ||
          element.kind !== "metric" ||
          p.status !== "kept" ||
          p.paused ||
          !Number.isFinite(Number(value)) ||
          !action.available("pages.writeReading")
        }
        onPress={() =>
          action.act("pages.writeReading", {
            id: requestKey("reading"),
            pageId: p.id,
            key: element!.key,
            value: Number(value),
            at: new Date().toISOString(),
            expectedVersion: p.version,
          })
        }
      >
        记录指标读数
      </Button>
      <Choices
        label={`watch 操作符：${p.title}`}
        value={watchOperator}
        values={[
          ["gt", "大于"],
          ["lt", "小于"],
          ["eq", "等于"],
        ]}
        onChange={setWatchOperator}
      />
      <Input label={`watch 阈值：${p.title}`} value={watchThreshold} onChange={setWatchThreshold} />
      <Input
        label={`watch 冷却（秒）：${p.title}`}
        value={watchCooldown}
        onChange={setWatchCooldown}
      />
      <Button
        disabled={
          !readingKey ||
          !watchThreshold.trim() ||
          !Number.isFinite(Number(watchThreshold)) ||
          !watchCooldown.trim() ||
          !Number.isInteger(Number(watchCooldown)) ||
          Number(watchCooldown) < 0 ||
          !action.available("pages.patch")
        }
        onPress={() =>
          action.act("pages.patch", {
            ...target,
            watch: {
              key: readingKey,
              operator: watchOperator,
              threshold: Number(watchThreshold),
              cooldownSeconds: Number(watchCooldown),
            },
          })
        }
      >
        保存 watch 定义
      </Button>
      <Button
        disabled={
          !p.routineId ||
          !element ||
          element.kind !== "metric" ||
          p.status !== "kept" ||
          p.paused ||
          !Number.isFinite(Number(value)) ||
          !action.available("pages.writeReading")
        }
        onPress={() =>
          action.act("pages.writeReading", {
            id: requestKey("reading"),
            pageId: p.id,
            key: element!.key,
            value: Number(value),
            at: new Date().toISOString(),
            expectedVersion: p.version,
            routineId: p.routineId,
          })
        }
      >
        运行例程
      </Button>
      <Button
        disabled={!p.routineId || !latestReading || !action.available("runRoutine")}
        onPress={() =>
          action.act<RoutineRunResult>(
            "runRoutine",
            {
              routineId: p.routineId!,
              readingId: latestReading!.id,
              at: new Date().toISOString(),
            },
            (result) => setRunResult(result),
          )
        }
      >
        按例程运行（runRoutine）
      </Button>
      {runResult && (
        <Text style={styles.muted}>
          例程 {runResult.routineId} 已运行于读数 {runResult.readingId} · 告警{" "}
          {runResult.alerts.length} 条
        </Text>
      )}
      <Feedback {...readings} />
      <CursorControls
        label="页面读数"
        cursor={afterReadingId}
        next={readings.data?.length === 50 ? readings.data.at(-1)?.id : undefined}
        loading={readings.loading}
        error={readings.error}
        setCursor={setAfterReading}
      />
      {(readings.data ?? []).map((r) => (
        <Text key={r.id} style={styles.muted}>
          {r.at} · {r.key} = {r.value}
        </Text>
      ))}
      <Text style={styles.text}>页面告警</Text>
      <Feedback {...alerts} />
      {(alerts.data ?? []).map((a) => (
        <Text key={a.sequence} style={styles.muted}>
          告警 #{a.sequence} · {a.at} · 读数 {a.readingId}
        </Text>
      ))}
      <Feedback {...action} />
      <Text style={styles.muted}>页面导出缺少服务端作用域注入，当前禁止导出。</Text>
    </Card>
  );
}
function ContextPreview() {
  const books = usePersonaQuery<Book[]>("domains", "books.list");
  const action = usePersonaAction("domains");
  const [taskId, setTaskId] = useState("");
  const [agentId, setAgentId] = useState("");
  const [role, setRole] = useState("owner");
  const tone = usePersonaQuery<ToneResolution>("domains", "tones.resolve", {
    ...(taskId ? { taskId } : {}),
    ...(agentId ? { agentId } : {}),
  });
  const context = usePersonaQuery<PromptContext>("domains", "context", {
    ...(taskId ? { taskId } : {}),
    ...(agentId ? { agentId } : {}),
    ...(role && role !== "owner" ? { role } : {}),
  });
  return (
    <Panel title="Agent 上下文预览">
      <Input label="语气解析待办 ID（可选）" value={taskId} onChange={setTaskId} />
      <Input label="语气解析 Agent ID（可选）" value={agentId} onChange={setAgentId} />
      <Input label="规则角色过滤" value={role} onChange={setRole} />
      <Feedback {...action} />
      <Feedback {...books} />
      <Feedback {...tone} />
      <Feedback {...context} />
      {context.data && (
        <Card>
          <Text style={styles.text}>
            语气{context.data.toneExplicitNone ? "（显式无）" : `：${context.data.tone}`}
          </Text>
          <Text style={styles.muted}>事实：{context.data.facts || "（无）"}</Text>
          <Text style={styles.muted}>规则：{context.data.rules || "（无）"}</Text>
          <Text style={styles.muted}>
            方向：{context.data.directions.map((d) => d.title).join("、") || "（无）"}
          </Text>
        </Card>
      )}
      {tone.data && (
        <Card>
          <Text style={styles.text}>
            语气卡 {tone.data.explicitNone ? "（显式无）" : (tone.data.card?.title ?? "无")}
          </Text>
          <Text style={styles.muted}>{tone.data.instruction || "（无语气指令）"}</Text>
        </Card>
      )}
      <Empty count={(books.data ?? []).length} />
      {(books.data ?? []).map((b) => (
        <RenderedBook key={b.id} book={b} role={role} />
      ))}
    </Panel>
  );
}
function RenderedBook({ book, role }: { book: Book; role: string }) {
  const result = usePersonaQuery<string>(
    "domains",
    book.kind === "factbook" ? "books.renderFacts" : "books.renderRules",
    book.kind === "factbook" ? { id: book.id } : { id: book.id, role: role || "owner" },
  );
  return (
    <Card>
      <Text style={styles.text}>
        {book.title} · {book.kind === "factbook" ? "事实书" : "规则书"}
      </Text>
      <Feedback {...result} />
      <Text style={styles.muted}>{result.data ?? "（渲染结果为空）"}</Text>
    </Card>
  );
}
function AuthorityPreview() {
  const [directionId, setDirectionId] = useState("");
  const input = directionId ? { directionId } : {};
  const validate = usePersonaQuery<AuthorityReport>("domains", "authority.validate", input);
  const aggregate = usePersonaQuery<AuthorityReport>("domains", "authority.aggregate", input);
  const report = validate.data ?? (validate.error ? aggregate.data : aggregate.data);
  return (
    <Panel title="领域权威校验">
      <Input label="方向 ID（可选）" value={directionId} onChange={setDirectionId} />
      <Feedback {...validate} />
      {validate.data && (
        <Card>
          <Text style={styles.text}>
            目标 {validate.data.goals.length} · 进行中 {validate.data.active} · 等待{" "}
            {validate.data.waiting} · 完成 {validate.data.completed} · 进度{" "}
            {Math.round(validate.data.progress * 100)}%
          </Text>
          {validate.data.goals.map((g) => (
            <Text key={g.goalId} style={styles.muted}>
              {g.goalId} · {g.state} · {g.authoritative ? "权威" : "非权威"}
              {g.missingTask ? " · 缺待办" : ""}
              {g.missingAgent ? " · 缺 Agent" : ""}
              {g.crossOwner ? " · 跨属主" : ""}
            </Text>
          ))}
        </Card>
      )}
      <Feedback {...aggregate} />
      {aggregate.data && !aggregate.error && (
        <Text style={styles.muted}>
          聚合（跨属主不抛错）：目标 {aggregate.data.goals.length} · 进行中 {aggregate.data.active}{" "}
          · 等待 {aggregate.data.waiting}
        </Text>
      )}
      {report && !validate.data && !aggregate.data && (
        <Text style={styles.muted}>权威校验未返回结果（跨属主目标会被 validate 拒绝）。</Text>
      )}
    </Panel>
  );
}
function WatchPreview() {
  const watch = usePersonaQuery<PageWatchState[]>("domains", "watch", {});
  return (
    <Panel title="页面监控状态">
      <Text style={styles.muted}>
        源 watch 端点需要作用域注入；共享路由当前未为该端点注入
        scopeId，读取失败会如实展示，不伪造状态。
      </Text>
      <Feedback {...watch} />
      <Empty count={watch.data?.length ?? 0} />
      {(watch.data ?? []).map((w) => (
        <Card key={w.pageId}>
          <Text style={styles.text}>
            {w.title} · {w.key} {w.operator} {w.threshold}
          </Text>
          <Text style={styles.muted}>
            值 {w.value ?? "—"} · {w.tripped ? "已触发" : "未触发"} · 上次告警{" "}
            {w.lastAlertAt ?? "无"}
          </Text>
        </Card>
      ))}
    </Panel>
  );
}
function Export({ source, id }: { source: "direction" | "book" | "tone"; id: string }) {
  const [format, setFormat] = useState("docx");
  const [requested, setRequested] = useState(false);
  const [downloadError, setDownloadError] = useState("");
  const result = usePersonaQuery<{
    filename: string;
    mimeType: string;
    bytes: Record<string, number>;
    sha256: string;
  }>("domains", "export", { source, id, format }, requested);
  return (
    <>
      <Choices
        label="导出格式"
        value={format}
        values={[
          ["docx", "Word"],
          ["xlsx", "Excel"],
        ]}
        onChange={(v) => {
          setFormat(v);
          setRequested(false);
        }}
      />
      <Button onPress={() => setRequested(true)}>生成导出文件</Button>
      <Feedback {...result} />
      <Feedback error={downloadError} />
      {result.data && (
        <>
          <Text style={styles.muted}>
            {result.data.filename} · SHA256 {result.data.sha256}
          </Text>
          <Button
            disabled={typeof document === "undefined"}
            onPress={() => {
              setDownloadError("");
              try {
                const r = result.data!;
                const data = decodeExportBytes(r.bytes);
                const url = URL.createObjectURL(new Blob([data], { type: r.mimeType }));
                const anchor = document.createElement("a");
                anchor.href = url;
                anchor.download = r.filename;
                anchor.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
              } catch (error) {
                setDownloadError(errorMessage(error));
              }
            }}
          >
            下载导出文件
          </Button>
          <Text style={styles.muted}>文件下载仅在 Web 端可用。</Text>
        </>
      )}
    </>
  );
}
