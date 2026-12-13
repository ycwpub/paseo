/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Structured forms use non-memoized controls and entity-specific actions. */
import { useState } from "react";
import { Linking } from "react-native";
import type {
  InboxItem,
  InboxTodoLink,
  InboxSettings,
  InboxRule,
  InboxEvent,
  InboxFollowup,
} from "@getpaseo/protocol/personal-inbox";
import { usePersona, usePersonaAction, usePersonaQuery } from "./context";
import { Button, Card, Choices, Empty, Feedback, Input, Panel, Row, Text, styles } from "./ui";
import { errorMessage, requestKey } from "./rpc";
const tiers = [
  ["needs_you", "需要你"],
  ["fyi", "知会"],
  ["noise", "噪音"],
] as const;
const targetOf = (item: InboxItem) => ({
  key: item.key,
  expectedVersion: item.version,
  expectedRevision: item.revision,
});
function listPageInput(input: { after?: string; tier: string; folder: string; done: string }) {
  return {
    limit: 30,
    ...(input.after ? { afterKey: input.after } : {}),
    ...(input.tier !== "all" ? { tier: input.tier } : {}),
    ...(input.folder ? { folderId: input.folder } : {}),
    ...(input.done !== "all" ? { done: input.done === "done" } : {}),
  };
}
export function Inbox() {
  const { client, refresh } = usePersona();
  const [tier, setTier] = useState("all");
  const [done, setDone] = useState("open");
  const [folder, setFolder] = useState("");
  const [after, setAfter] = useState<string>();
  const [selected, setSelected] = useState("");
  const [checked, setChecked] = useState<string[]>([]);
  const [undoId, setUndoId] = useState("");
  const [folderName, setFolderName] = useState("");
  const [ruleBody, setRuleBody] = useState("");
  const [ruleTier, setRuleTier] = useState("needs_you");
  const [newRuleId, setNewRuleId] = useState(() => requestKey("rule"));
  const [retriage, setRetriage] = useState<{ busy: boolean; error: string; count: number }>({
    busy: false,
    error: "",
    count: -1,
  });
  const action = usePersonaAction("inbox");
  const runRetriage = async () => {
    setRetriage({ busy: true, error: "", count: -1 });
    try {
      const result = (await client.personaQuery("inbox", "retriage", {}, { timeout: 20000 })) as {
        retriaged: string[];
      };
      setRetriage({ busy: false, error: "", count: result.retriaged.length });
      refresh();
    } catch (error) {
      setRetriage({ busy: false, error: errorMessage(error), count: -1 });
    }
  };
  const page = usePersonaQuery<{
    items: InboxItem[];
    nextAfterKey: string | null;
  }>("inbox", "listPage", listPageInput({ after, tier, folder, done }));
  const settings = usePersonaQuery<InboxSettings>("inbox", "getSettings");
  const folders = usePersonaQuery<{ id: string; name: string }[]>("inbox", "folders");
  const items = page.data?.items ?? [];
  function reset() {
    setAfter(undefined);
    setChecked([]);
  }
  function batch(op: "batchDone" | "merge") {
    const actionId = requestKey("inbox");
    void action.act(
      op,
      {
        actionId,
        targets: items.filter((i) => checked.includes(i.key)).map(targetOf),
      },
      (_result, submitted) => {
        setUndoId((submitted as { actionId: string }).actionId);
        setChecked([]);
      },
    );
  }
  return (
    <>
      <Panel title="收件箱分流">
        <Choices
          label="消息层级"
          value={tier}
          values={[["all", "全部"], ...tiers]}
          onChange={(v) => {
            setTier(v);
            reset();
          }}
        />
        <Choices
          label="完成筛选"
          value={done}
          values={[
            ["open", "未完成"],
            ["done", "已完成"],
            ["all", "所有状态"],
          ]}
          onChange={(v) => {
            setDone(v);
            reset();
          }}
        />
        <Choices
          label="文件夹筛选"
          value={folder}
          values={[["", "所有文件夹"], ...(folders.data ?? []).map((f) => [f.id, f.name] as const)]}
          onChange={(v) => {
            setFolder(v);
            reset();
          }}
        />
        <Row>
          <Button disabled={retriage.busy} onPress={() => void runRetriage()}>
            {retriage.busy ? "正在重新分流…" : "模型重新分流（retriage）"}
          </Button>
          {retriage.count >= 0 && <Text style={styles.muted}>已重新分流 {retriage.count} 项</Text>}
        </Row>
        <Feedback error={retriage.error} busy={retriage.busy} />
        <Feedback {...page} />
        <Feedback {...action} />
        <Empty count={items.length} />
        {items.map((item) => (
          <Card key={item.key}>
            <Text style={styles.text}>{item.body.slice(0, 180)}</Text>
            <Text style={styles.muted}>
              {item.source.kind} · {item.source.account} · {item.tier} ·{" "}
              {item.classification.reason}
            </Text>
            {item.classification.summary ? (
              <Text style={styles.text}>摘要：{item.classification.summary}</Text>
            ) : null}
            <Row>
              <Button
                accessibilityLabel={`查看消息：${item.body.slice(0, 60)}`}
                onPress={() => setSelected(item.key)}
              >
                消息详情
              </Button>
              <Button
                variant={checked.includes(item.key) ? "secondary" : "ghost"}
                onPress={() =>
                  setChecked((ids) =>
                    ids.includes(item.key)
                      ? ids.filter((id) => id !== item.key)
                      : [...ids, item.key],
                  )
                }
              >
                {checked.includes(item.key) ? "取消选择" : "选择消息"}
              </Button>
            </Row>
          </Card>
        ))}
        <Row>
          <Button
            disabled={!page.data?.nextAfterKey}
            onPress={() => {
              setAfter(page.data!.nextAfterKey!);
              setChecked([]);
            }}
          >
            下一页消息
          </Button>
          <Button disabled={!after} onPress={reset}>
            返回第一页
          </Button>
          <Button
            disabled={!checked.length || !action.available("batchDone")}
            onPress={() => batch("batchDone")}
          >
            批量完成
          </Button>
          <Button
            disabled={checked.length < 2 || checked.length > 20 || !action.available("merge")}
            onPress={() => batch("merge")}
          >
            合并选中消息
          </Button>
          <Button
            disabled={!undoId || !action.available("undo")}
            onPress={() => action.act("undo", { actionId: undoId }, () => setUndoId(""))}
          >
            撤销上次批量操作
          </Button>
        </Row>
      </Panel>
      {selected && <InboxDetail key={selected} itemKey={selected} />}
      <Panel title="文件夹与分流规则">
        <Input label="新文件夹名称" value={folderName} onChange={setFolderName} />
        <Button
          disabled={!folderName.trim() || !action.available("createFolder")}
          onPress={() =>
            action.act("createFolder", { id: requestKey("folder"), name: folderName }, () =>
              setFolderName(""),
            )
          }
        >
          创建文件夹
        </Button>
        <Input label="规则包含文本" value={ruleBody} onChange={setRuleBody} />
        <Choices label="规则分流层级" value={ruleTier} values={tiers} onChange={setRuleTier} />
        <Button
          disabled={!ruleBody.trim() || !settings.data || !action.available("configureRules")}
          onPress={() =>
            action.act(
              "configureRules",
              {
                rules: [
                  ...(settings.data?.rules ?? []),
                  {
                    id: newRuleId,
                    bodyIncludes: ruleBody,
                    tier: ruleTier,
                  },
                ],
              },
              () => {
                setRuleBody("");
                setNewRuleId(requestKey("rule"));
              },
            )
          }
        >
          添加分流规则
        </Button>
        <Feedback {...settings} />
        {(settings.data?.rules ?? []).map((r: InboxRule) => (
          <Row key={r.id}>
            <Text style={styles.text}>
              {r.bodyIncludes ?? r.kind ?? "所有消息"} → {r.tier}
            </Text>
            <Button
              disabled={!action.available("configureRules")}
              onPress={() =>
                action.act("configureRules", {
                  rules: settings.data!.rules.filter((x) => x.id !== r.id),
                })
              }
            >
              移除规则
            </Button>
          </Row>
        ))}
        <Feedback {...folders} />
      </Panel>
    </>
  );
}
// oxlint-disable-next-line complexity -- Independent action guards keep this detail form declarative.
function InboxDetail({ itemKey }: { itemKey: string }) {
  const item = usePersonaQuery<InboxItem>("inbox", "get", { key: itemKey });
  const folders = usePersonaQuery<{ id: string; name: string }[]>("inbox", "folders");
  const link = usePersonaQuery<InboxTodoLink | null>("inbox", "getTodoLink", {
    key: itemKey,
  });
  const followups = usePersonaQuery<InboxFollowup[]>("inbox", "followups", { key: itemKey });
  const [before, setBefore] = useState<number>();
  const history = usePersonaQuery<{
    entries: { sequence: number; event: InboxEvent }[];
    nextBeforeSequence: number | null;
  }>("inbox", "historyPage", {
    key: itemKey,
    limit: 20,
    ...(before ? { beforeSequence: before } : {}),
  });
  const action = usePersonaAction("inbox");
  const [draft, setDraft] = useState<string | null>(null);
  const [todoTitle, setTodoTitle] = useState("");
  const [permission, setPermission] = useState("");
  const [destination, setDestination] = useState("");
  const [undoId, setUndoId] = useState("");
  const current = item.data;
  const target = current ? targetOf(current) : null;
  return (
    <Panel title="原消息与详情">
      <Feedback {...item} />
      {current && target && (
        <>
          <Text style={styles.text}>{current.body}</Text>
          <Text style={styles.muted}>
            {current.source.kind} / {current.source.account} · 版本 {current.version} · 修订{" "}
            {current.revision}
          </Text>
          <Text style={styles.muted}>
            分类依据：{current.classification.by} · {current.classification.reason}
          </Text>
          {current.classification.summary ? (
            <Text style={styles.text}>AI 摘要：{current.classification.summary}</Text>
          ) : null}
          {current.follow ? (
            <Text style={styles.muted}>
              跟进托管：{current.follow.targetType} {current.follow.targetId} ·{" "}
              {current.follow.status} · 版本 {current.follow.version}
            </Text>
          ) : null}
          <Feedback {...followups} />
          {(followups.data ?? []).map((f) => (
            <Text key={f.followupId} style={styles.muted}>
              跟进链 {f.followupId} · {f.targetType} {f.targetId} · {f.status} · 版本 {f.version}
            </Text>
          ))}
          <Button
            disabled={!/^https?:\/\//.test(current.sourceUrl)}
            onPress={() => Linking.openURL(current.sourceUrl).catch(() => undefined)}
          >
            打开原消息
          </Button>
          {current.attachments.map((a) => (
            <Text key={a.id} style={styles.muted}>
              附件：{a.name} · {a.mediaType} · {a.size ?? "未知大小"}
            </Text>
          ))}
          <Choices
            label="手动分类"
            value={current.tier}
            values={tiers}
            onChange={(tier) => action.act("updateItemWithReceipt", { ...target, tier })}
          />
          <Choices
            label="归档文件夹"
            value={current.folderId ?? ""}
            values={[["", "无文件夹"], ...(folders.data ?? []).map((f) => [f.id, f.name] as const)]}
            onChange={(folderId) =>
              action.act("updateItemWithReceipt", {
                ...target,
                folderId: folderId || null,
              })
            }
          />
          <Row>
            <Button
              disabled={!action.available("updateItemWithReceipt")}
              onPress={() =>
                action.act("updateItemWithReceipt", {
                  ...target,
                  muted: !current.muted,
                })
              }
            >
              {current.muted ? "取消静音" : "静音消息"}
            </Button>
            <Button
              disabled={!action.available(current.done ? "undo" : "batchDone")}
              onPress={() => {
                if (current.done) void action.act("undo", { actionId: current.done.actionId });
                else {
                  const actionId = requestKey("done");
                  void action.act(
                    "batchDone",
                    { actionId, targets: [target] },
                    (_result, submitted) => setUndoId((submitted as { actionId: string }).actionId),
                  );
                }
              }}
            >
              {current.done ? "撤销完成" : "标记完成"}
            </Button>
            <Button
              disabled={!undoId || !action.available("undo")}
              onPress={() => action.act("undo", { actionId: undoId }, () => setUndoId(""))}
            >
              撤销本次完成
            </Button>
            <Button
              disabled={!current.mergeActionId || !action.available("unmerge")}
              onPress={() => action.act("unmerge", { actionId: current.mergeActionId })}
            >
              解除合并
            </Button>
          </Row>
          <Text style={styles.muted}>合并成员：{current.members.join("、") || "无"}</Text>
          <Input
            label="回复草稿"
            value={draft ?? current.draft?.body ?? ""}
            onChange={setDraft}
            multiline
          />
          {current.draft && (
            <Text style={styles.muted}>
              已保存草稿（{current.draft.version}）：{current.draft.body}
            </Text>
          )}
          <Button
            disabled={!action.available("saveDraftWithReceipt")}
            onPress={() =>
              action.act("saveDraftWithReceipt", {
                ...target,
                body: draft ?? current.draft?.body ?? "",
              })
            }
          >
            保存草稿
          </Button>
          <Input label="原权限请求 ID" value={permission} onChange={setPermission} />
          <Input label="转发目的地" value={destination} onChange={setDestination} />
          <Row>
            <Button
              disabled={
                !permission.trim() ||
                !(draft ?? current.draft?.body ?? "").trim() ||
                !action.available("reply")
              }
              onPress={() =>
                action.act("reply", {
                  ...target,
                  actionId: requestKey("reply"),
                  permissionRequestId: permission,
                  body: draft ?? current.draft?.body ?? "",
                })
              }
            >
              回复原消息
            </Button>
            <Button
              disabled={
                !permission.trim() ||
                !destination.trim() ||
                !(draft ?? current.draft?.body ?? "").trim() ||
                !action.available("forward")
              }
              onPress={() =>
                action.act("forward", {
                  ...target,
                  actionId: requestKey("forward"),
                  permissionRequestId: permission,
                  body: draft ?? current.draft?.body ?? "",
                  destination,
                })
              }
            >
              转发消息
            </Button>
          </Row>
          <Text style={styles.muted}>发送必须引用原权限请求；无投递适配器时不能发送。</Text>
          <Row>
            <Button
              disabled={!!current.done || !action.available("followup")}
              onPress={() =>
                action.act("followup", {
                  ...target,
                  followupId: requestKey("followup"),
                })
              }
            >
              自动跟进等待中的任务
            </Button>
            {current.follow?.status === "unknown" ? (
              <Button
                disabled={!action.available("reconcileFollowup")}
                onPress={() =>
                  action.act("reconcileFollowup", {
                    actionId: `${current.follow!.followupId}:${current.follow!.targetType}:${current.follow!.targetId}`,
                  })
                }
              >
                核对跟进结果
              </Button>
            ) : null}
          </Row>
          <Input label="转换待办标题" value={todoTitle} onChange={setTodoTitle} />
          <Button
            disabled={!!link.data || !action.available("convertToTodo")}
            onPress={() =>
              action.act("convertToTodo", {
                ...target,
                actionId: requestKey("todo"),
                ...(todoTitle ? { title: todoTitle } : {}),
              })
            }
          >
            转换为待办
          </Button>
          {link.data && (
            <Text style={styles.text}>
              已关联待办 {link.data.todoId} · 原版本 {link.data.sourceVersion}
            </Text>
          )}
        </>
      )}
      <Feedback {...action} />
      <Feedback {...link} />
      <Feedback {...history} />
      {(history.data?.entries ?? []).map((e) => (
        <Card key={e.sequence}>
          <Text style={styles.muted}>历史版本 {e.event.version}</Text>
          <Text style={styles.text}>{e.event.body}</Text>
        </Card>
      ))}
      <Button
        disabled={!history.data?.nextBeforeSequence}
        onPress={() => setBefore(history.data!.nextBeforeSequence!)}
      >
        更早消息版本
      </Button>
    </Panel>
  );
}
