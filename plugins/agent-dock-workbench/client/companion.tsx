import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Image, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { AgentChat } from "@getpaseo/plugin/client/ui";
import type { z } from "zod";
import { TextAssistField, type TextAssistOptions } from "./text-assist.js";
import {
  companionCommandRpc,
  companionSnapshotRpc,
  petsRpc,
  petAssetRpc,
  defaultLifecycleConfig,
  type CompanionCommand,
  type CompanionState,
  type CompanionTask,
  type checkSchema,
  type petsStateSchema,
} from "../shared/companion.js";

const labels = {
  planned: "计划中",
  running: "执行中",
  review: "待验收",
  needs_user: "等待用户",
  accepted: "已通过",
  cancelled: "已取消",
};
const lines = (value: string) =>
  value
    .split("\n")
    .map((item) => item.trim())
    .filter(Boolean);
function petStatusRow(tasks: CompanionTask[] = []) {
  if (tasks.some((task) => task.state === "running")) return 7;
  if (tasks.some((task) => task.state === "needs_user")) return 6;
  if (tasks.some((task) => task.state === "review")) return 8;
  return 0;
}

export function CompanionPanel({ theme, layout, navigation }: PluginScreenProps) {
  const load = useRpc(companionSnapshotRpc);
  const command = useRpc(companionCommandRpc);
  const petCommand = useRpc(petsRpc);
  const asset = useRpc(petAssetRpc);
  const [state, setState] = useState<CompanionState | null>(null);
  const [pets, setPets] = useState<z.infer<typeof petsStateSchema>>({
    pets: [],
    selectedId: "builtin",
  });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(true);
  const [confirm, setConfirm] = useState<{ title: string; run: () => Promise<unknown> } | null>(
    null,
  );
  const [agentId, setAgentId] = useState("");
  const [name, setName] = useState("助手");
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [doneWhen, setDoneWhen] = useState("");
  const [cwd, setCwd] = useState("");
  const [inheritCwd, setInheritCwd] = useState(false);
  const [profileId, setProfileId] = useState("");
  const [checks, setChecks] = useState<Record<string, z.infer<typeof checkSchema>[]>>({});
  const [routing, setRouting] = useState("");
  const [lifecycle, setLifecycle] = useState(JSON.stringify(defaultLifecycleConfig, null, 2));
  const [chatText, setChatText] = useState("");
  const [watchCommand, setWatchCommand] = useState("");
  const [interval, setIntervalSeconds] = useState("60");
  const [cooldown, setCooldown] = useState("300");
  const [timeout, setTimeoutSeconds] = useState("30");
  const [expiresAt, setExpiresAt] = useState("");
  const [repeat, setRepeat] = useState(false);
  const [channel, setChannel] = useState<"agent_message" | "github_comment" | "lark_reply">(
    "agent_message",
  );
  const [target, setTarget] = useState("");
  const [body, setBody] = useState("");
  const [zipPath, setZipPath] = useState("");
  const [sprite, setSprite] = useState<string>();
  const [frame, setFrame] = useState(0);
  const [chatOpen, setChatOpen] = useState(false);
  const colors = theme.colors;
  const styles = useMemo(() => {
    const border = { padding: 10, borderWidth: 1, borderColor: colors.border, borderRadius: 6 };
    return {
      button: { ...border, opacity: pending ? 0.5 : 1 },
      input: { ...border, color: colors.foreground },
      text: { color: colors.foreground },
      row: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 8 },
      card: { ...border, gap: 8 },
      heading: { color: colors.foreground, fontSize: 18, fontWeight: "600" as const },
      muted: { color: colors.foregroundMuted },
      danger: { color: colors.statusDanger },
      root: { backgroundColor: colors.surface0, flex: 1 },
      fill: { flex: 1 },
      chat: { flex: 1, minHeight: 240 },
      content: { padding: layout.compact ? 12 : 24, gap: 14 },
      spaced: { gap: 6 },
      builtin: {
        width: 72,
        height: 64,
        borderRadius: 14,
        borderWidth: 2,
        borderColor: colors.foreground,
        justifyContent: "center" as const,
        alignItems: "center" as const,
      },
    };
  }, [colors, pending, layout.compact]);
  const buttonStyle = styles.button;
  const textStyle = styles.text;
  const rowStyle = styles.row;
  const busy = useRef(false);
  const run = (work: () => Promise<unknown>) => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError("");
    void work()
      .then(async () => {
        const [current, petState] = await Promise.all([load({}), petCommand({ action: "list" })]);
        if (mounted.current) {
          setState(current);
          setPets(petState);
        }
        return undefined;
      })
      .catch((reason) => {
        if (mounted.current) setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        busy.current = false;
        if (mounted.current) setPending(false);
      });
  };
  const send = (input: CompanionCommand) => run(() => command(input));
  const ask = (input: CompanionCommand, warning: string) =>
    setConfirm({ title: warning, run: () => command(input) });
  const button = (label: string, onPress: () => void, key = label) => (
    <Pressable
      key={key}
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={pending}
      style={buttonStyle}
      onPress={onPress}
    >
      <Text style={textStyle}>{label}</Text>
    </Pressable>
  );
  const assistContext = useCallback(
    () => ({
      purpose: "Companion task",
      agentName: name,
      sessionTitle: title,
      cwd,
      extra: notes,
      cards: lines(doneWhen),
    }),
    [name, title, cwd, notes, doneWhen],
  );
  const field = (
    label: string,
    value: string,
    change: (value: string) => void,
    multiline = false,
    mode?: TextAssistOptions["mode"],
  ) =>
    mode ? (
      <TextAssistField
        label={label}
        value={value}
        onChangeText={change}
        mode={mode}
        colors={colors}
        resetKey={`${state?.mainAgentId ?? "new"}:${label}`}
        context={assistContext}
        editable={!pending}
        multiline={multiline}
        placeholder={label}
        placeholderTextColor={colors.foregroundMuted}
        style={styles.input}
      />
    ) : (
      <TextInput
        accessibilityLabel={label}
        placeholder={label}
        placeholderTextColor={colors.foregroundMuted}
        value={value}
        onChangeText={change}
        multiline={multiline}
        style={styles.input}
      />
    );
  const heading = (value: string) => <Text style={styles.heading}>{value}</Text>;
  const native = (id: string) =>
    navigation
      ? button("打开原生会话", () => navigation.openAgent({ agentId: id }), `open-${id}`)
      : null;
  const taskInput = () => ({
    title,
    notes,
    doneWhen: lines(doneWhen),
    cwd: cwd.trim() || undefined,
    inheritCwd,
    profileId: profileId.trim() || undefined,
  });
  useEffect(() => {
    mounted.current = true;
    let active = true;
    void Promise.all([load({}), petCommand({ action: "list" })])
      .then(([current, petState]) => {
        if (active) {
          setState(current);
          setPets(petState);
          setRouting(JSON.stringify(current.routing, null, 2));
          setLifecycle(JSON.stringify(current.lifecycle, null, 2));
        }
        return undefined;
      })
      .catch((reason) => {
        if (active) setError(String(reason));
      });
    const timer = setInterval(() => {
      if (!busy.current)
        void Promise.all([load({}), petCommand({ action: "list" })])
          .then(([current, petState]) => {
            if (active) {
              setState(current);
              setPets(petState);
            }
            return undefined;
          })
          .catch((reason) => {
            if (active) setError(String(reason));
          });
    }, 5000);
    return () => {
      active = false;
      mounted.current = false;
      clearInterval(timer);
    };
  }, [load, petCommand]);
  useEffect(() => {
    let active = true;
    setSprite(undefined);
    if (pets.selectedId !== "builtin")
      void asset({ id: pets.selectedId })
        .then((value) => {
          if (active) setSprite(value.dataUri);
          return undefined;
        })
        .catch((reason) => {
          if (active) setError(String(reason));
        });
    return () => {
      active = false;
    };
  }, [asset, pets.selectedId]);
  useEffect(() => {
    const timer = setInterval(() => setFrame((value) => value + 1), 140);
    return () => clearInterval(timer);
  }, []);
  const main = state?.companions.find(
    (item) => item.agentId === state.mainAgentId && item.state === "active",
  );
  const selectedPet = pets.pets.find((pet) => pet.id === pets.selectedId);
  const petRow = petStatusRow(
    state?.tasks.filter((task) => task.ownerAgentId === main?.agentId && !task.archivedAt),
  );
  const size = selectedPet ? Math.min(2, 96 / selectedPet.cellHeight) : 1;
  const taskChecks = (task: CompanionTask) =>
    checks[task.id] ?? task.doneWhen.map((criterion) => ({ criterion, met: false, evidence: "" }));
  const atlas = useMemo(
    () => ({
      width: (selectedPet?.cellWidth ?? 0) * size,
      height: (selectedPet?.cellHeight ?? 0) * size,
      overflow: "hidden" as const,
    }),
    [selectedPet, size],
  );
  const imageStyle = useMemo(
    () => ({
      width: atlas.width * 8,
      height: atlas.height * 9,
      position: "absolute" as const,
      left: 0,
      top: 0,
      transform: [
        { translateX: -(frame % (selectedPet?.frameCounts[petRow] ?? 1)) * atlas.width },
        { translateY: -petRow * atlas.height },
      ],
    }),
    [atlas, frame, petRow, selectedPet],
  );
  const imageSource = useMemo(() => ({ uri: sprite }), [sprite]);
  const updateEvidence = (task: CompanionTask, index: number, value: string) =>
    setChecks((current) => {
      const values = (current[task.id] ?? taskChecks(task)).slice();
      values[index] = { criterion: task.doneWhen[index], met: !!value.trim(), evidence: value };
      return { ...current, [task.id]: values };
    });
  const renderCheck = (task: CompanionTask, check: z.infer<typeof checkSchema>, index: number) => (
    <View key={check.criterion} style={styles.spaced}>
      <Text style={textStyle}>{check.criterion}</Text>
      {field(
        `验收证据 ${task.id} ${index}`,
        check.evidence ?? "",
        (value) => updateEvidence(task, index, value),
        true,
      )}
    </View>
  );

  const header = () => (
    <View style={styles.card}>
      {heading("协调伙伴")}
      {error ? (
        <Text accessibilityRole="alert" style={styles.danger}>
          {error}
        </Text>
      ) : null}
      {pending ? (
        <Text accessibilityLiveRegion="polite" style={textStyle}>
          正在执行并保存...
        </Text>
      ) : null}
      {confirm ? (
        <View style={styles.card}>
          <Text style={textStyle}>{confirm.title}</Text>
          <View style={rowStyle}>
            {button("确认执行", () => {
              const work = confirm.run;
              setConfirm(null);
              run(work);
            })}
            {button("取消确认", () => setConfirm(null))}
          </View>
        </View>
      ) : null}
      {button("刷新状态", () => run(async () => {}))}
      {!state ? <Text style={textStyle}>正在加载...</Text> : null}
      {field("原生 Agent ID（认领或托管）", agentId, setAgentId)}
      {field("伙伴昵称", name, setName, false, "title_generate")}
      <View style={rowStyle}>
        {button("认领主 Agent", () =>
          ask(
            { type: "main.adopt", agentId, name },
            "确认认领此原生 Agent？已有工作请使用交接保留归属。",
          ),
        )}
        {main ? button("修改昵称", () => send({ type: "main.rename", name })) : null}
        {main
          ? button("让主 Agent 休息", () =>
              ask(
                { type: "main.release", confirmed: true },
                "仅解除主 Agent 认领，不终止或归档原生会话。未完成工作仍保留。",
              ),
            )
          : null}
        {button("归档非主 Agent", () =>
          ask(
            { type: "agent.archive", agentId },
            "将通过原生 API 归档该 Agent，受认领的主 Agent 不允许归档。",
          ),
        )}
      </View>
      <Text style={styles.muted}>
        主 Agent 保护覆盖本面板；平台没有归档前置 hook，其他原生入口归档后会暂停协调。
      </Text>
      {main
        ? state?.companions
            .filter(
              (item) =>
                item.state === "released" &&
                [state.tasks, state.watches, state.drafts, state.sideChats].some((list) =>
                  list.some((work) => work.ownerAgentId === item.agentId),
                ),
            )
            .map((item) =>
              button(
                `接管 ${item.name} 的工作`,
                () =>
                  ask(
                    { type: "main.takeover", fromAgentId: item.agentId, confirmed: true },
                    "仅转移任务、监听、发件箱与侧聊归属；不恢复停止任务、不外发草稿，原生父子关系暂不变。",
                  ),
                `takeover-${item.id}`,
              ),
            )
        : null}
    </View>
  );
  const petAccessibilityState = useMemo(
    () => ({ disabled: !main, expanded: chatOpen && !!main }),
    [main, chatOpen],
  );
  const pressPet = useCallback(() => {
    if (!main) return;
    if (AgentChat) setChatOpen((value) => !value);
    else if (navigation) navigation.openAgent({ agentId: main.agentId });
    else setError("当前客户端不支持原生会话，请升级客户端。");
  }, [main, navigation]);
  const renderCompanion = () => (
    <>
      <View style={styles.card}>
        <View style={rowStyle}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={main ? `与伙伴 ${main.name} 对话` : "伙伴休息中，请先认领主 Agent"}
            accessibilityHint="打开原生伙伴会话，可发送消息和处理权限"
            accessibilityState={petAccessibilityState}
            disabled={!main}
            onPress={pressPet}
          >
            {selectedPet && sprite ? (
              <View style={atlas}>
                <Image accessible={false} source={imageSource} style={imageStyle} />
              </View>
            ) : (
              <View style={styles.builtin}>
                <Text style={textStyle}>{main ? "AI" : "休息"}</Text>
              </View>
            )}
          </Pressable>
          <View style={styles.spaced}>
            <Text style={textStyle}>
              {main ? `${main.name} · 第 ${main.generation} 代 · ${main.lifeStage}` : "尚未认领"}
            </Text>
            <Text style={styles.muted}>{main ? "点击伙伴，直接对话" : "在下方认领原生 Agent"}</Text>
            {main ? native(main.agentId) : null}
          </View>
        </View>
      </View>
      {chatOpen && main && AgentChat ? (
        <View style={styles.chat}>
          {button("收起伙伴对话", () => setChatOpen(false))}
          <AgentChat key={main.agentId} agentId={main.agentId} testID="companion-native-chat" />
        </View>
      ) : null}
    </>
  );
  return (
    <View style={styles.root}>
      {renderCompanion()}
      <ScrollView style={styles.fill} contentContainerStyle={styles.content}>
        {header()}
        {heading("任务与托管")}
        {field("任务或侧聊标题", title, setTitle, false, "title_generate")}
        {field("任务说明与返工意见", notes, setNotes, true, "prompt_optimize")}
        {field("验收条件（每行一项）", doneWhen, setDoneWhen, true, "description_polish")}
        {field("工作目录（服务器绝对路径，留空使用路由）", cwd, setCwd)}
        {field("路由档案 ID（可选）", profileId, setProfileId)}
        <View style={rowStyle}>
          {button(inheritCwd ? "继承主目录：开" : "继承主目录：关", () =>
            setInheritCwd(!inheritCwd),
          )}
          {button("新建计划", () => send({ type: "task.plan", ...taskInput() }))}
          {button("托管已有 Agent", () =>
            ask(
              { type: "task.adopt", agentId, ...taskInput() },
              "托管现有会话，保持其历史和原生权限，不另建 Agent。",
            ),
          )}
        </View>
        {state?.tasks.map((task) => (
          <View key={task.id} style={styles.card}>
            <Text style={textStyle}>
              {task.title} · {labels[task.state]} · 第 {task.round} 轮
              {task.archivedAt ? " · 已折叠归档" : ""}
            </Text>
            <Text selectable style={textStyle}>
              {task.notes}
            </Text>
            {task.pauseText ? (
              <Text style={styles.danger}>{task.pauseText}；需要用户确认才能继续</Text>
            ) : null}
            {taskChecks(task).map((check, index) => renderCheck(task, check, index))}
            <View style={rowStyle}>
              {task.agentId ? native(task.agentId) : null}
              {["planned", "needs_user"].includes(task.state)
                ? button(
                    task.pausedAt ? "确认恢复任务" : "开始任务",
                    () =>
                      task.pausedAt
                        ? ask(
                            { type: "task.start", taskId: task.id, consent: true },
                            "确认恢复被用户停止的任务？将继续原生会话。",
                          )
                        : send({ type: "task.start", taskId: task.id, consent: false }),
                    `start-${task.id}`,
                  )
                : null}
              {task.state === "running"
                ? button(
                    "停止任务",
                    () =>
                      ask(
                        { type: "task.stop", taskId: task.id, reason: "用户从面板停止" },
                        "使用原生 reload 中断当前轮，后续恢复需要再次确认。",
                      ),
                    `stop-${task.id}`,
                  )
                : null}
              {task.state === "review"
                ? button(
                    "证据通过验收",
                    () =>
                      send({
                        type: "task.review",
                        taskId: task.id,
                        verdict: "accepted",
                        checks: taskChecks(task),
                        note: notes,
                      }),
                    `accept-${task.id}`,
                  )
                : null}
              {["review", "needs_user", "planned"].includes(task.state)
                ? button(
                    "返工",
                    () =>
                      send({
                        type: "task.review",
                        taskId: task.id,
                        verdict: "rework",
                        checks: taskChecks(task),
                        note: notes,
                      }),
                    `rework-${task.id}`,
                  )
                : null}
              {["review", "planned", "needs_user"].includes(task.state)
                ? button(
                    "取消任务",
                    () =>
                      ask(
                        {
                          type: "task.review",
                          taskId: task.id,
                          verdict: "cancelled",
                          checks: [],
                          note: notes,
                        },
                        "关闭此任务，原生会话和历史不会删除。",
                      ),
                    `cancel-${task.id}`,
                  )
                : null}
              {["accepted", "cancelled"].includes(task.state)
                ? button(
                    "重开任务",
                    () =>
                      ask(
                        { type: "task.reopen", taskId: task.id, consent: true },
                        "确认重开已关闭任务？不会立即开工。",
                      ),
                    `reopen-${task.id}`,
                  )
                : null}
              {["accepted", "cancelled"].includes(task.state) && task.archivedAt
                ? button(
                    "恢复归档任务",
                    () => send({ type: "task.restore", taskId: task.id }),
                    `restore-${task.id}`,
                  )
                : null}
              {["accepted", "cancelled"].includes(task.state) && !task.archivedAt
                ? button(
                    "折叠归档任务",
                    () => send({ type: "task.archive", taskId: task.id }),
                    `archive-${task.id}`,
                  )
                : null}
              {task.agentId
                ? button(
                    "释放托管",
                    () =>
                      ask(
                        { type: "task.release", taskId: task.id },
                        "解除托管并保留原生会话，不停止执行，不归档。",
                      ),
                    `release-${task.id}`,
                  )
                : null}
            </View>
            {state.reviews
              .filter((review) => review.taskId === task.id)
              .map((review) => (
                <Text key={review.id} selectable style={styles.muted}>
                  {review.createdAt} · {labels[review.verdict]} · {review.note}
                </Text>
              ))}
          </View>
        ))}
        {state?.archiveBatches
          .filter((batch) => !batch.undoneAt)
          .map((batch) =>
            button(`撤销归档批次 ${batch.id}`, () =>
              send({ type: "archive.undo", batchId: batch.id }),
            ),
          )}
        {heading("侧聊与路由")}
        {field("侧聊消息", chatText, setChatText, true, "message_polish")}
        {button("新开原生侧聊", () =>
          send({
            type: "chat.open",
            title,
            text: chatText,
            cwd: cwd.trim() || undefined,
            inheritCwd,
            profileId: profileId.trim() || undefined,
          }),
        )}
        {state?.sideChats.map((chat) => (
          <View key={chat.id} style={rowStyle}>
            <Text style={textStyle}>
              {chat.title} · {chat.cwd}
              {chat.dispatch ? " · 派发待恢复" : ""}
            </Text>
            {native(chat.agentId)}
            {button(`发送侧聊 ${chat.title}`, () =>
              send({ type: "chat.send", chatId: chat.id, text: chatText }),
            )}
          </View>
        ))}
        {field("路由配置 JSON（provider / cwd / keywords / 默认档案）", routing, setRouting, true)}
        {button("保存路由", () =>
          run(() => command({ type: "routing.set", routing: JSON.parse(routing) })),
        )}
        {heading("条件监听")}
        {field("条件 Shell 命令（0 命中，1 未命中）", watchCommand, setWatchCommand, true)}
        {field("间隔秒", interval, setIntervalSeconds)}
        {field("冷却秒", cooldown, setCooldown)}
        {field("超时秒", timeout, setTimeoutSeconds)}
        {field("过期时间 ISO（可选）", expiresAt, setExpiresAt)}
        <View style={rowStyle}>
          {button(repeat ? "重复监听" : "只触发一次", () => setRepeat(!repeat))}
          {button("创建条件监听", () =>
            ask(
              {
                type: "watch.create",
                name: title,
                command: watchCommand,
                cwd,
                intervalSeconds: Number(interval),
                timeoutSeconds: Number(timeout),
                cooldownSeconds: Number(cooldown),
                expiresAt: expiresAt || undefined,
                mode: repeat ? "repeat" : "once",
                confirmed: true,
              },
              "此命令将在 daemon 机器的指定目录执行，请确认命令内容和权限。",
            ),
          )}
        </View>
        {state?.watches.map((watch) => (
          <View key={watch.id} style={styles.card}>
            <Text style={textStyle}>
              {watch.name} · {watch.state} · 触发 {watch.fireCount} · 异常 {watch.failCount}
            </Text>
            <Text selectable style={textStyle}>
              {watch.lastOutput}
            </Text>
            <View style={rowStyle}>
              {button(`检查条件 ${watch.name}`, () =>
                send({ type: "watch.run", watchId: watch.id }),
              )}
              {button(`暂停监听 ${watch.name}`, () =>
                send({ type: "watch.state", watchId: watch.id, state: "paused" }),
              )}
              {button(`启用监听 ${watch.name}`, () =>
                send({ type: "watch.state", watchId: watch.id, state: "active" }),
              )}
            </View>
          </View>
        ))}
        {heading("待确认发件箱")}
        <View style={rowStyle}>
          {(["agent_message", "github_comment", "lark_reply"] as const).map((value) =>
            button(`${value === channel ? "已选 " : ""}${value}`, () => setChannel(value)),
          )}
        </View>
        {field("外发目标（Agent ID / owner/repo#issue / 飞书消息 ID）", target, setTarget)}
        {field("草稿正文", body, setBody, true, "message_polish")}
        {button("保存外发草稿", () => send({ type: "draft.create", channel, target, body }))}
        {state?.drafts.map((draft) => (
          <View key={draft.id} style={styles.card}>
            <Text style={textStyle}>
              {draft.channel} · {draft.target} · {draft.state}
            </Text>
            <Text selectable style={textStyle}>
              {draft.body}
            </Text>
            {draft.lastError ? <Text style={styles.danger}>{draft.lastError}</Text> : null}
            <View style={rowStyle}>
              {!["sent", "sending", "discarded"].includes(draft.state)
                ? button(`确认外发 ${draft.id}`, () =>
                    ask(
                      {
                        type: "draft.send",
                        draftId: draft.id,
                        confirmed: true,
                        retryUncertain: draft.state === "uncertain",
                      },
                      draft.state === "uncertain"
                        ? "上次结果不确定，请先核对目标。重试可能造成重复发送，仍要执行吗？"
                        : `确认向 ${draft.target} 发送以上正文？`,
                    ),
                  )
                : null}
              {!["sent", "sending", "discarded"].includes(draft.state)
                ? button(`丢弃草稿 ${draft.id}`, () =>
                    send({ type: "draft.discard", draftId: draft.id }),
                  )
                : null}
            </View>
          </View>
        ))}
        {heading("原生权限")}
        {state?.permissions.map((permission) => (
          <View key={`${permission.agentId}-${permission.requestId}`} style={styles.card}>
            <Text style={textStyle}>
              {permission.title} · {permission.agentId}
            </Text>
            <View style={rowStyle}>
              {native(permission.agentId)}
              {button(`允许权限 ${permission.requestId}`, () =>
                ask(
                  {
                    type: "permission.respond",
                    agentId: permission.agentId,
                    requestId: permission.requestId,
                    decision: "allow",
                    confirmed: true,
                  },
                  "请在原生会话检查完整权限请求，确认允许？",
                ),
              )}
              {button(`拒绝权限 ${permission.requestId}`, () =>
                ask(
                  {
                    type: "permission.respond",
                    agentId: permission.agentId,
                    requestId: permission.requestId,
                    decision: "deny",
                    confirmed: true,
                  },
                  "确认拒绝这项权限？",
                ),
              )}
            </View>
          </View>
        ))}
        {heading("生命周期与传承")}
        {state?.metrics ? (
          <Text selectable style={textStyle}>
            {JSON.stringify(state.metrics, null, 2)}
          </Text>
        ) : null}
        {field("生命周期配置 JSON", lifecycle, setLifecycle, true)}
        {button("保存生命周期配置", () =>
          run(() => command({ type: "lifecycle.configure", config: JSON.parse(lifecycle) })),
        )}
        <View style={rowStyle}>
          {button("整理维护", () =>
            ask(
              { type: "maintenance.run" },
              "折叠已关闭任务，并向主 Agent 排队发送上下文整理请求。",
            ),
          )}
          {button("提出交接", () =>
            send({
              type: "handoff.propose",
              reason: notes || "用户提出交接",
              name: name || undefined,
              cwd: cwd || undefined,
            }),
          )}
        </View>
        {state?.handoffs.map((handoff) => (
          <View key={handoff.id} style={styles.card}>
            <Text style={textStyle}>
              {handoff.successorName} · {handoff.state} · {handoff.reason}
            </Text>
            {handoff.error ? <Text style={styles.danger}>{handoff.error}</Text> : null}
            <Text style={styles.muted}>
              归属提交：{handoff.state} · 旧会话归档：{handoff.retirement} · 交接说明：
              {handoff.briefing.state}（不是独立验收任务）
            </Text>
            {handoff.briefing.summary ? (
              <Text selectable style={textStyle}>
                {handoff.briefing.summary}
              </Text>
            ) : null}
            {handoff.briefing.error ? (
              <Text style={styles.danger}>{handoff.briefing.error}</Text>
            ) : null}
            {handoff.items.map((item) => (
              <Text key={`${item.kind}-${item.id}`} style={styles.muted}>
                {item.kind} · {item.id} · {item.state} · {item.detail ?? ""}
              </Text>
            ))}
            <View style={rowStyle}>
              {!["completed", "aborted"].includes(handoff.state)
                ? button(`确认交接 ${handoff.id}`, () =>
                    ask(
                      { type: "handoff.confirm", handoffId: handoff.id, confirmed: true },
                      "确认创建接班原生 Agent 并转移任务、监听、草稿和侧聊？旧会话归档为只读，历史保留；已停止任务不会恢复。",
                    ),
                  )
                : null}
              {!["completed", "aborted"].includes(handoff.state)
                ? button(`撤回交接 ${handoff.id}`, () =>
                    ask(
                      { type: "handoff.abort", handoffId: handoff.id },
                      "撤回未完成交接，已有接班会话保留但不再认领。",
                    ),
                  )
                : null}
              {handoff.toAgentId ? native(handoff.toAgentId) : null}
              {handoff.state === "completed" &&
              (handoff.retirement === "failed" ||
                ["pending", "failed"].includes(handoff.briefing.state))
                ? button(`重试交接收尾 ${handoff.id}`, () =>
                    ask(
                      { type: "handoff.briefing.retry", handoffId: handoff.id, confirmed: true },
                      "仅重试归档与尚未送达的交接说明，不重建接班 Agent、不重做归属转移。",
                    ),
                  )
                : null}
            </View>
            {handoff.steps.map((step) => (
              <Text
                key={`${step.at}-${step.step}-${step.ok}-${step.detail ?? ""}`}
                style={styles.muted}
              >
                {step.at} · {step.step} · {step.ok ? "成功" : "失败"}
              </Text>
            ))}
          </View>
        ))}
        {state?.companions.map((companion) => (
          <Text key={companion.id} style={styles.muted}>
            {companion.name} · 第 {companion.generation} 代 · {companion.state} · 峰值年龄{" "}
            {companion.peakAgeScore}
          </Text>
        ))}
        {state?.maintenance.map((item) => (
          <Text key={item.id} style={textStyle}>
            {item.createdAt} · 维护 {item.state} · {item.error ?? item.summary ?? ""}
          </Text>
        ))}
        {heading("宠物素材")}
        {field("服务器宠物 ZIP 绝对路径", zipPath, setZipPath)}
        {button("导入宠物包", () =>
          setConfirm({
            title: "导入服务器本地 ZIP，最多 24MB，仅接受校验后的 8×9 PNG/WebP 精灵图。",
            run: () => petCommand({ action: "import", filePath: zipPath, confirmed: true }),
          }),
        )}
        {button("使用内置伙伴", () => run(() => petCommand({ action: "select", id: "builtin" })))}
        {pets.pets.map((pet) => (
          <View key={pet.id} style={rowStyle}>
            <Text style={textStyle}>{pet.name}</Text>
            {button(`使用宠物 ${pet.name}`, () =>
              run(() => petCommand({ action: "select", id: pet.id })),
            )}
            {button(`删除宠物 ${pet.name}`, () =>
              setConfirm({
                title: "确认删除该宠物素材？不会删除任何原生会话。",
                run: () => petCommand({ action: "delete", id: pet.id, confirmed: true }),
              }),
            )}
          </View>
        ))}
        {heading("工作信号")}
        {state?.recoveryAudit
          ?.slice(-20)
          .toReversed()
          .map((item) => (
            <Text key={item.id} selectable style={styles.muted}>
              恢复 {item.action} · {item.subjectId} · {item.detail}
            </Text>
          ))}
        {state?.signals
          .slice(-50)
          .toReversed()
          .map((signal) => (
            <Text key={signal.id} selectable style={textStyle}>
              {signal.title}：{signal.detail}
            </Text>
          ))}
      </ScrollView>
    </View>
  );
}
