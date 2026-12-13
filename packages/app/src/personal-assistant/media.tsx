/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Structured forms use non-memoized controls and entity-specific actions. */
import { useState } from "react";
import type {
  Recording,
  Review,
  UrgentRule,
  UrgentCall,
  Subscription,
  SubscriptionItem,
  Minutes,
  TranscriptLine,
  ScheduleEntitySchema,
} from "@getpaseo/protocol/personal-media";
import type { z } from "zod";
import { usePersona, usePersonaAction } from "./context";
import { RecordingMaterials } from "./media-materials";
import { useRecordingSegments } from "./media-segments";
import { useOffsetList } from "./pagination";
import {
  Button,
  Card,
  Choices,
  Feedback,
  Input,
  Panel,
  Row,
  Text,
  styles,
  confirmRemove,
} from "./ui";
import { requestKey } from "./rpc";
import { VIDEO_PRESETS, VIDEO_UPLOAD_CAP } from "../native-persona/video-attach-prep";
export function Media() {
  const [tab, setTab] = useState("recordings");
  return (
    <>
      <Panel title="录音与回顾">
        <Choices
          label="媒体类型"
          value={tab}
          onChange={setTab}
          values={[
            ["recordings", "录音与纪要"],
            ["reviews", "日周回顾"],
            ["calls", "紧急来电"],
            ["receive", "通话接收"],
            ["video", "视频附件"],
            ["subscriptions", "订阅"],
          ]}
        />
        <Text style={styles.muted}>
          外部操作按主机独立能力开放；请求回执不代表外部执行已完成，请查看记录状态。
        </Text>
      </Panel>
      {tab === "recordings" && <Recordings />}
      {tab === "reviews" && <Reviews />}
      {tab === "calls" && <Calls />}
      {tab === "receive" && <CallReceiver />}
      {tab === "video" && <VideoAttachment />}
      {tab === "subscriptions" && <Subscriptions />}
    </>
  );
}
function Recordings() {
  const list = useOffsetList<Recording>("personal-media", "recordings.list", "录音");
  const action = usePersonaAction("personal-media");
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState("meeting");
  const [selected, setSelected] = useState("");
  return (
    <Panel title="录音记录">
      <Input label="录音标题" value={title} onChange={setTitle} />
      <Choices
        label="录音类型"
        value={kind}
        onChange={setKind}
        values={[
          ["meeting", "会议"],
          ["note", "随记"],
          ["day", "全天"],
        ]}
      />
      <Button
        disabled={!title.trim() || !action.available("recordings.create")}
        onPress={() =>
          action.act(
            "recordings.create",
            {
              id: requestKey("recording"),
              title,
              kind,
              startedAt: new Date().toISOString(),
            },
            () => setTitle(""),
          )
        }
      >
        创建录音记录
      </Button>
      <Text style={styles.muted}>创建后可导入音频片段或编辑逐字稿；本页面不进行持续后台录音。</Text>
      <Feedback {...list} />
      {list.navigation}
      {(list.data ?? []).map((r) => (
        <Card key={r.id}>
          <Text style={styles.text}>
            {r.title} · {r.state} · {r.startedAt}
          </Text>
          <Button onPress={() => setSelected(r.id)}>录音详情：{r.title}</Button>
        </Card>
      ))}
      {list.data?.find((r) => r.id === selected) && (
        <RecordingDetail key={selected} recording={list.data.find((r) => r.id === selected)!} />
      )}
      <Feedback {...action} />
    </Panel>
  );
}
// oxlint-disable-next-line complexity -- Independent recording-state and numeric action guards are declarative.
function RecordingDetail({ recording: r }: { recording: Recording }) {
  const action = usePersonaAction("personal-media");
  const segments = useRecordingSegments(r.id);
  const minutes = useOffsetList<Minutes>("personal-media", "minutes.list", "纪要", {
    id: r.id,
    limit: 30,
  });
  const [text, setText] = useState(r.finalLines.map((l) => l.text).join("\n"));
  const [summary, setSummary] = useState("");
  const [actions, setActions] = useState("");
  const [structuredActions, setStructuredActions] = useState<
    NonNullable<Minutes["structuredActions"]>
  >([]);
  const [what, setWhat] = useState("");
  const [owner, setOwner] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [citationSequence, setCitationSequence] = useState("");
  const [citationMaterial, setCitationMaterial] = useState("");
  const [position, setPosition] = useState("0");
  const [label, setLabel] = useState("");
  const [end, setEnd] = useState("1000");
  const [sequence, setSequence] = useState("");
  const [localError, setLocalError] = useState("");
  const target = { id: r.id, expectedRevision: r.revision };
  const originalSequences =
    r.state === "final"
      ? r.finalLines.map((l) => l.sequence)
      : (segments.data ?? []).map((s) => s.segment.sequence);
  const lines: TranscriptLine[] = text
    .split("\n")
    .map((lineText, index) => ({ text: lineText, sequence: originalSequences[index] ?? index }));
  const validPosition =
    !!position.trim() && Number.isSafeInteger(Number(position)) && Number(position) >= 0;
  const validEnd =
    !!end.trim() && Number.isSafeInteger(Number(end)) && Number(end) > Number(position);
  function importAudio() {
    setLocalError("");
    const picker = document.createElement("input");
    picker.type = "file";
    picker.accept = "audio/wav,audio/ogg,audio/mp4,video/mp4";
    picker.addEventListener(
      "change",
      async () => {
        const file = picker.files?.[0];
        if (!file) return;
        if (file.size > 1048576) {
          setLocalError("单片段不能超过 1 MiB，请先分段");
          return;
        }
        if (!["audio/wav", "audio/ogg", "audio/mp4", "video/mp4"].includes(file.type)) {
          setLocalError("不支持此音频类型");
          return;
        }
        try {
          const bytes = new Uint8Array(await file.arrayBuffer());
          let binary = "";
          for (const b of bytes) binary += String.fromCharCode(b);
          await action.act("recordings.append", {
            ...target,
            segment: {
              sequence: Number(sequence),
              startMs: Number(position),
              endMs: Number(end),
              mime: file.type,
            },
            bytesBase64: btoa(binary),
          });
        } catch {
          setLocalError("读取本地音频失败");
        }
      },
      { once: true },
    );
    picker.click();
  }
  return (
    <Card>
      <Text style={styles.text}>
        {r.title} · 修订 {r.revision} · 逐字稿修订 {r.textRevision}
      </Text>
      <Row>
        {(
          [
            ["pause", "暂停录音"],
            ["resume", "继续录音"],
            ["stop", "停止录音"],
          ] as const
        ).map(([operation, controlLabel]) => (
          <Button
            key={operation}
            disabled={r.state === "final" || !action.available("recordings.control")}
            onPress={() => action.act("recordings.control", { ...target, operation })}
          >
            {controlLabel}
          </Button>
        ))}
      </Row>
      <Input label="片段开始或书签位置（毫秒）" value={position} onChange={setPosition} />
      <Input label="片段结束（毫秒）" value={end} onChange={setEnd} />
      <Input label="新片段序号（非负整数）" value={sequence} onChange={setSequence} />
      <Text style={styles.muted}>
        片段按 100 条分批读取；未加载完整列表前不能定稿。不以列表长度推断新序号。
      </Text>
      <Button
        disabled={
          typeof document === "undefined" ||
          segments.loading ||
          !!segments.error ||
          r.state !== "recording" ||
          !validPosition ||
          !validEnd ||
          !sequence.trim() ||
          !Number.isSafeInteger(Number(sequence)) ||
          Number(sequence) < 0 ||
          !!segments.data?.some((s) => s.segment.sequence === Number(sequence)) ||
          !action.available("recordings.append")
        }
        onPress={importAudio}
      >
        导入音频片段
      </Button>
      <Input label="书签标签" value={label} onChange={setLabel} />
      <Button
        disabled={!label.trim() || !validPosition || !action.available("recordings.bookmark")}
        onPress={() =>
          action.act("recordings.bookmark", {
            ...target,
            positionMs: Number(position),
            label,
          })
        }
      >
        添加书签
      </Button>
      {r.bookmarks.map((b) => (
        <Text key={`${b.positionMs}-${b.label}`} style={styles.muted}>
          {b.positionMs}ms · {b.label}
        </Text>
      ))}
      <Feedback error={localError} />
      <Feedback {...segments} />
      <Button disabled={!segments.canLoad} onPress={segments.loadNext}>
        加载下一批录音片段
      </Button>
      <Text style={styles.muted}>
        {segments.complete ? "录音片段已全部读取" : "录音片段尚未全部读取"} · 已读取{" "}
        {segments.data?.length ?? 0} 条
      </Text>
      {(segments.data ?? []).map((s) => (
        <Text key={s.segment.sequence} style={styles.muted}>
          片段 {s.segment.sequence}：{s.segment.startMs}-{s.segment.endMs}ms · {s.ack.bytes} 字节 ·{" "}
          {s.segment.text ?? "未转写"}
        </Text>
      ))}
      <Input label="逐字稿（每行一段）" value={text} onChange={setText} multiline />
      <Text style={styles.muted}>
        逐字稿每行对应原片段，当前序号：{originalSequences.join("、") || "无"}
        。新增或删除片段需先更新音频记录。
      </Text>
      <Row>
        <Button
          disabled={
            !text.trim() ||
            !originalSequences.length ||
            lines.length !== originalSequences.length ||
            (r.state !== "final" && (segments.loading || !!segments.error || !segments.complete)) ||
            !action.available(
              r.state === "final" ? "recordings.edit_transcript" : "recordings.finalize",
            )
          }
          onPress={() =>
            action.act(r.state === "final" ? "recordings.edit_transcript" : "recordings.finalize", {
              ...target,
              lines,
              speakers: r.speakers,
            })
          }
        >
          保存逐字稿
        </Button>
        <Button
          disabled={!action.available("recordings.transcribe")}
          onPress={() => action.act("recordings.transcribe", target)}
        >
          自动转写
        </Button>
      </Row>
      <Input label="纪要摘要" value={summary} onChange={setSummary} multiline />
      <RecordingMaterials recording={r} />
      <Button
        disabled={!action.available("minutes.generate")}
        onPress={() => action.act("minutes.generate", target)}
      >
        自动生成纪要
      </Button>
      <Input label="纪要行动（每行一项）" value={actions} onChange={setActions} multiline />
      <Input label="结构化行动内容" value={what} onChange={setWhat} />
      <Input label="行动负责人" value={owner} onChange={setOwner} />
      <Input label="行动到期日（YYYY-MM-DD）" value={dueDate} onChange={setDueDate} />
      <Choices
        label="行动引用片段"
        value={citationSequence}
        values={[
          ["", "不引用片段"],
          ...r.finalLines.map(
            (l) => [String(l.sequence), `片段 ${l.sequence}: ${l.text.slice(0, 80)}`] as const,
          ),
        ]}
        onChange={setCitationSequence}
      />
      <Choices
        label="行动引用材料"
        value={citationMaterial}
        values={[["", "不引用材料"], ...(r.materials ?? []).map((m) => [m.id, m.title] as const)]}
        onChange={setCitationMaterial}
      />
      <Button
        disabled={
          !what.trim() ||
          (!!dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) ||
          structuredActions.length >= 100
        }
        onPress={() => {
          setStructuredActions((old) => [
            ...old,
            {
              id: requestKey("action"),
              what,
              ...(owner ? { owner } : {}),
              ...(dueDate ? { dueDate } : {}),
              citations: [
                ...(citationSequence ? [{ sequence: Number(citationSequence) }] : []),
                ...(citationMaterial ? [{ materialId: citationMaterial }] : []),
              ],
            },
          ]);
          setWhat("");
        }}
      >
        加入纪要行动
      </Button>
      {structuredActions.map((a) => (
        <Row key={a.id}>
          <Text style={styles.text}>
            {a.what} · {a.owner} · {a.dueDate}
          </Text>
          <Button onPress={() => setStructuredActions((old) => old.filter((v) => v.id !== a.id))}>
            移除行动：{a.what}
          </Button>
        </Row>
      ))}
      <Button
        disabled={!summary.trim() || !action.available("minutes.save")}
        onPress={() =>
          action.act("minutes.save", {
            ...target,
            title: r.title,
            summary,
            structuredActions,
            citations: r.finalLines.map((l) => l.sequence),
            actions: actions
              .split("\n")
              .map((s) => s.trim())
              .filter(Boolean),
          })
        }
      >
        保存人工纪要
      </Button>
      <Feedback {...minutes} />
      {minutes.navigation}
      {(minutes.data ?? []).map((m) => (
        <Card key={m.version}>
          <Text style={styles.text}>
            {m.title} · 版本 {m.version}
          </Text>
          <Text style={styles.text}>{m.summary}</Text>
          {(m.structuredActions ?? []).map((a) => (
            <Text key={a.id} style={styles.text}>
              {a.what} · {a.owner} · {a.deadline ?? a.dueDate}
            </Text>
          ))}
          <Text style={styles.muted}>
            引用片段 {m.citations.join(", ")} · 行动 {m.actions.join("；")}
          </Text>
        </Card>
      ))}
      <Button
        disabled={!action.available("recordings.delete")}
        onPress={() => confirmRemove("删除录音", () => action.act("recordings.delete", target))}
      >
        删除录音
      </Button>
      <Feedback {...action} />
    </Card>
  );
}
function Reviews() {
  const { capabilities } = usePersona();
  const [sources, setSources] = useState(["recordings"]);
  const list = useOffsetList<Review>("personal-media", "reviews.list", "回顾");
  const schedules = useOffsetList<z.infer<typeof ScheduleEntitySchema>>(
    "personal-media",
    "schedules.list",
    "日程",
    { limit: 30 },
  );
  const action = usePersonaAction("personal-media");
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [timezone, setTimezone] = useState(Intl.DateTimeFormat().resolvedOptions().timeZone);
  return (
    <Panel title="日周回顾">
      <Input label="回顾日期（YYYY-MM-DD）" value={date} onChange={setDate} />
      <Input label="回顾时区" value={timezone} onChange={setTimezone} />
      {[
        ["recordings", "录音", true],
        ["todos", "待办统计", capabilities.mediaWeeklyTodos],
        ["assistant", "助手节奏", capabilities.mediaWeeklyAssistantRhythm],
      ].map(([id, label, enabled]) => (
        <Button
          key={String(id)}
          disabled={!enabled}
          onPress={() =>
            setSources((old) =>
              old.includes(String(id)) ? old.filter((v) => v !== id) : [...old, String(id)],
            )
          }
        >
          {sources.includes(String(id)) ? "排除" : "包含"}
          {String(label)}
        </Button>
      ))}
      <Row>
        <Button
          disabled={!action.available("reviews.day")}
          onPress={() => action.act("reviews.day", { date, timezone })}
        >
          生成日回顾
        </Button>
        <Button
          disabled={!action.available("reviews.week")}
          onPress={() => action.act("reviews.week", { date, timezone, sourceIds: sources })}
        >
          生成周回顾
        </Button>
      </Row>
      <Feedback {...list} />
      {(list.data ?? []).map((r) => (
        <ReviewDetail key={r.id} review={r} />
      ))}
      {list.navigation}
      <Feedback {...schedules} />
      {schedules.navigation}
      {(schedules.data ?? []).map((s) => (
        <Card key={s.id}>
          <Text style={styles.text}>
            回顾日程 {s.from} 至 {s.to} · {s.state}
          </Text>
          {!!s.error && <Text style={styles.error}>{s.error}</Text>}
          <Button
            disabled={!action.available("schedules.delete")}
            onPress={() =>
              action.act("schedules.delete", { id: s.id, expectedRevision: s.revision })
            }
          >
            取消回顾日程
          </Button>
        </Card>
      ))}
      <Feedback {...action} />
    </Panel>
  );
}
function ReviewDetail({ review: r }: { review: Review }) {
  const [summary, setSummary] = useState(r.summary);
  const [from, setFrom] = useState(r.from);
  const [to, setTo] = useState(r.to);
  const [voiceReceipt, setVoiceReceipt] = useState("");
  const action = usePersonaAction("personal-media");
  const target = { id: r.id, expectedRevision: r.revision };
  return (
    <Card>
      <Text style={styles.text}>
        {r.kind === "day" ? "日回顾" : "周回顾"} {r.date} · {r.state}
      </Text>
      <Input label={`回顾摘要：${r.date}`} value={summary} onChange={setSummary} multiline />
      {(r.pages ?? []).map((p) => (
        <Card key={p.kind}>
          <Text style={styles.text}>{p.kind}</Text>
          {p.measures && (
            <Text style={styles.text}>
              完成 {p.measures.completed} · 新建 {p.measures.created} · 消息 {p.measures.messages}
            </Text>
          )}
          {(p.items ?? []).map((i) => (
            <Text key={i.id} style={styles.text}>
              {i.title} · {i.state} · {i.project}
            </Text>
          ))}
          {(p.bars ?? []).map((b) => (
            <Text key={b.project} style={styles.text}>
              {b.project}：{b.count}
            </Text>
          ))}
          {(p.days ?? []).map((d) => (
            <Text key={d.date} style={styles.text}>
              {d.date}：{d.hours.join(", ")}
            </Text>
          ))}
        </Card>
      ))}
      {r.sources.map((s) => (
        <Text key={s.id} style={styles.muted}>
          来源 {s.id}：{s.status} {s.detail}
        </Text>
      ))}
      {r.gaps.map((g) => (
        <Text key={`${g.from}-${g.to}`} style={styles.muted}>
          覆盖缺口 {g.from} 至 {g.to}
        </Text>
      ))}
      {r.blocks.map((b) => (
        <Card key={b.key}>
          <Text style={styles.text}>{b.note.summary}</Text>
          {b.note.citations.map((c) => (
            <Text key={`${c.recordingId}-${c.sequence}`} style={styles.muted}>
              原录音 {c.recordingId} · 段 {c.sequence}
            </Text>
          ))}
        </Card>
      ))}
      {r.actions.map((a) => (
        <Row key={a.id}>
          <Text style={styles.text}>
            {a.title} · {a.status}
          </Text>
          <Button
            disabled={!action.available("reviews.confirm_action")}
            onPress={() =>
              action.act("reviews.confirm_action", {
                ...target,
                actionId: a.id,
              })
            }
          >
            确认回顾行动
          </Button>
        </Row>
      ))}
      <Row>
        <Button
          disabled={!action.available("reviews.update")}
          onPress={() => action.act("reviews.update", { ...target, summary })}
        >
          保存回顾
        </Button>
        <Button
          disabled={!action.available("reviews.voice")}
          onPress={() =>
            action.act<{ receiptId: string }>("reviews.voice", target, (v) =>
              setVoiceReceipt(v.receiptId),
            )
          }
        >
          语音回顾
        </Button>
        <Button
          disabled={
            !Number.isFinite(Date.parse(from)) ||
            !Number.isFinite(Date.parse(to)) ||
            Date.parse(to) <= Date.parse(from) ||
            !action.available("reviews.schedule")
          }
          onPress={() =>
            action.act("reviews.schedule", {
              id: requestKey("schedule"),
              reviewId: r.id,
              date: r.date,
              timezone: r.timezone,
              from,
              to,
            })
          }
        >
          安排回顾日程
        </Button>
        <Button
          disabled={!action.available("reviews.delete")}
          onPress={() => confirmRemove("删除回顾", () => action.act("reviews.delete", target))}
        >
          删除回顾
        </Button>
      </Row>
      <Input label={`回顾日程开始：${r.date}`} value={from} onChange={setFrom} />
      <Input label={`回顾日程结束：${r.date}`} value={to} onChange={setTo} />
      {!!voiceReceipt && (
        <Text style={styles.muted}>语音请求回执：{voiceReceipt}；不代表已播放。</Text>
      )}
      <Feedback {...action} />
    </Card>
  );
}
type RuleEntity = UrgentRule & { revision: number };
function Calls() {
  const rules = useOffsetList<RuleEntity>("personal-media", "rules.list", "来电规则");
  const calls = useOffsetList<UrgentCall>("personal-media", "calls.list", "来电记录");
  const action = usePersonaAction("personal-media");
  const [id, setId] = useState("");
  const [rule, setRule] = useState("");
  const [title, setTitle] = useState("");
  const [severity, setSeverity] = useState("5");
  return (
    <Panel title="紧急来电规则">
      <Input label="来电规则 ID" value={id} onChange={setId} />
      <Input label="最低严重度（0-10）" value={severity} onChange={setSeverity} />
      <Button
        disabled={
          !id.trim() ||
          !severity.trim() ||
          !Number.isFinite(Number(severity)) ||
          Number(severity) < 0 ||
          Number(severity) > 10 ||
          !action.available("rules.create")
        }
        onPress={() =>
          action.act("rules.create", {
            id,
            enabled: false,
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            minSeverity: Number(severity),
            maxAttempts: 1,
            dailyLimit: 1,
            spacingMs: 60000,
          })
        }
      >
        保存停用来电规则
      </Button>
      <Feedback {...rules} />
      {rules.navigation}
      {(rules.data ?? []).map((r) => (
        <Row key={r.id}>
          <Text style={styles.text}>
            {r.id} · {r.enabled ? "启用" : "停用"} · 最低严重度 {r.minSeverity}
          </Text>
          <Button onPress={() => setRule(r.id)}>选择来电规则</Button>
          <Button
            disabled={!action.available("rules.delete")}
            onPress={() =>
              action.act("rules.delete", {
                id: r.id,
                expectedRevision: r.revision,
              })
            }
          >
            删除来电规则
          </Button>
        </Row>
      ))}
      <Input label="来电记录标题" value={title} onChange={setTitle} />
      <Text style={styles.muted}>选择规则：{rule || "未选择"}</Text>
      <Button
        disabled={
          !rule ||
          !title.trim() ||
          !severity.trim() ||
          !Number.isFinite(Number(severity)) ||
          Number(severity) < 0 ||
          Number(severity) > 10 ||
          !action.available("calls.create")
        }
        onPress={() =>
          action.act("calls.create", {
            id: requestKey("call"),
            key: requestKey("event"),
            ruleId: rule,
            severity: Number(severity),
            title,
          })
        }
      >
        创建来电记录
      </Button>
      <Feedback {...calls} />
      {calls.navigation}
      {(calls.data ?? []).map((c) => (
        <Card key={c.id}>
          <Text style={styles.text}>
            {c.title} · {c.state} · 尝试 {c.attempts}
          </Text>
          {!!c.error && <Text style={styles.error}>{c.error}</Text>}
          <Row>
            <Button
              disabled={!action.available("calls.dispatch")}
              onPress={() => action.act("calls.dispatch", { id: c.id })}
            >
              拨打来电
            </Button>
            <Button
              disabled={!action.available("calls.cancel")}
              onPress={() =>
                action.act("calls.cancel", {
                  id: c.id,
                  expectedRevision: c.revision,
                })
              }
            >
              取消来电
            </Button>
            <Button
              disabled={!action.available("calls.delete")}
              onPress={() =>
                confirmRemove("删除来电记录", () =>
                  action.act("calls.delete", {
                    id: c.id,
                    expectedRevision: c.revision,
                  }),
                )
              }
            >
              删除来电记录
            </Button>
          </Row>
        </Card>
      ))}
      <Feedback {...action} />
    </Panel>
  );
}
function CallReceiver() {
  return (
    <Panel title="通话接收">
      <Text style={styles.muted}>
        来电接听、振铃、挂断与超时由原生消费方驱动（native-persona/call-consumer 与 Apple/Harmony 的
        NativeCallCenter），通过排队信号与回执完成；不通过 system.call 打开 URL 冒充接听。
      </Text>
    </Panel>
  );
}
function VideoAttachment() {
  return (
    <Panel title="视频附件">
      <Text style={styles.muted}>
        原生 Photos 选片与 cap 感知转码在原生目标完成；上传上限{" "}
        {Math.round(VIDEO_UPLOAD_CAP / (1 << 20))} MiB，超出时按 {VIDEO_PRESETS.join(" → ")}{" "}
        从大到小导出 H.264。屏幕 H264 编码不冒充视频附件。
      </Text>
    </Panel>
  );
}
function Subscriptions() {
  const list = useOffsetList<Subscription>("personal-media", "subscriptions.list", "订阅");
  const { capabilities } = usePersona();
  const action = usePersonaAction("personal-media");
  const [sourceId, setSourceId] = useState("");
  const [mode, setMode] = useState("push");
  const [tool, setTool] = useState("");
  const [itemsPath, setItemsPath] = useState("$.items");
  const [titlePath, setTitlePath] = useState("$.title");
  const [interval, setInterval] = useState("60000");
  const [groupBy, setGroupBy] = useState("source");
  const [inbox, setInbox] = useState("yes");
  const [kb, setKb] = useState("no");
  return (
    <Panel title="订阅来源">
      <Input label="订阅来源 ID" value={sourceId} onChange={setSourceId} />
      <Choices
        label="订阅方式"
        value={mode}
        values={[
          ["push", "推送入库"],
          ["poll", "工具轮询"],
        ]}
        onChange={setMode}
      />
      {mode === "poll" && (
        <>
          <Choices
            label="轮询工具名"
            value={tool}
            values={((capabilities.mediaSubscriptionTools as string[] | undefined) ?? []).map(
              (name) => [name, name] as const,
            )}
            onChange={setTool}
          />
          <Input label="列表路径" value={itemsPath} onChange={setItemsPath} />
          <Input label="标题路径" value={titlePath} onChange={setTitlePath} />
          <Input label="轮询间隔（毫秒）" value={interval} onChange={setInterval} />
        </>
      )}
      <Button
        disabled={
          !sourceId.trim() ||
          (mode === "poll" &&
            (!tool.trim() ||
              !interval.trim() ||
              !Number.isSafeInteger(Number(interval)) ||
              Number(interval) < 1000)) ||
          !action.available("subscriptions.create")
        }
        onPress={() =>
          action.act(
            "subscriptions.create",
            {
              id: requestKey("subscription"),
              sourceId,
              mode,
              enabled: false,
              groupBy,
              destinations: { inbox: inbox === "yes", kb: kb === "yes" },
              ...(mode === "poll"
                ? {
                    intervalMs: Number(interval),
                    recipe: {
                      mode: "items",
                      tool,
                      args: {},
                      itemsPath,
                      fields: { title: titlePath },
                    },
                  }
                : {}),
            },
            () => setSourceId(""),
          )
        }
      >
        保存停用订阅
      </Button>
      <Choices
        label="订阅分组"
        value={groupBy}
        values={[
          ["source", "按来源"],
          ["thread", "按线程"],
          ["thing", "按事情"],
        ]}
        onChange={setGroupBy}
      />
      <Choices
        label="投递收件箱"
        value={inbox}
        values={[
          ["yes", "启用收件箱"],
          ["no", "关闭收件箱"],
        ]}
        onChange={setInbox}
      />
      <Choices
        label="投递知识库"
        value={kb}
        values={[
          ["yes", "启用知识库"],
          ["no", "关闭知识库"],
        ]}
        onChange={setKb}
      />
      <Feedback {...list} />
      {(list.data ?? []).map((s) => (
        <SubscriptionDetail key={s.id} subscription={s} />
      ))}
      {list.navigation}
      <Feedback {...action} />
    </Panel>
  );
}
function SubscriptionDetail({ subscription: s }: { subscription: Subscription }) {
  const action = usePersonaAction("personal-media");
  const items = useOffsetList<SubscriptionItem>(
    "personal-media",
    "subscriptions.items",
    "订阅条目",
    {
      id: s.id,
      limit: 100,
    },
  );
  const health = useOffsetList<{ id: string; status: string; signature: string }>(
    "personal-media",
    "subscriptions.delivery_health",
    "订阅投递",
    { id: s.id, limit: 100 },
  );
  const groups = useOffsetList<{ key: string; items: SubscriptionItem[] }>(
    "personal-media",
    "subscriptions.groups",
    "订阅分组",
    { id: s.id },
  );
  const destinations = useOffsetList<{
    id: string;
    signature: string;
    destination: string;
    status: string;
    receiptId?: string;
  }>("personal-media", "subscriptions.destination_health", "订阅目的地", { id: s.id });
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  return (
    <Card>
      <Text style={styles.text}>
        {s.sourceId} · {s.mode} · {s.health} · {s.enabled ? "已启用" : "已停用"}
      </Text>
      {!!s.error && <Text style={styles.error}>{s.error}</Text>}
      <Text style={styles.muted}>
        失败 {s.failures} · 下次 {s.nextAt} · 上次成功 {s.lastSuccessAt ?? "无"}
      </Text>
      <Row>
        <Button
          disabled={!action.available("subscriptions.update")}
          onPress={() =>
            action.act("subscriptions.update", {
              id: s.id,
              sourceId: s.sourceId,
              mode: s.mode,
              enabled: !s.enabled,
              expectedRevision: s.revision,
              ...(s.groupBy ? { groupBy: s.groupBy } : {}),
              ...(s.destinations ? { destinations: s.destinations } : {}),
              ...(s.mode === "poll" ? { recipe: s.recipe, intervalMs: s.intervalMs } : {}),
            })
          }
        >
          {s.enabled ? "停用订阅" : "启用入库订阅"}
        </Button>
        <Button
          disabled={!s.enabled || !action.available("subscriptions.poll")}
          onPress={() => action.act("subscriptions.poll", { id: s.id })}
        >
          轮询订阅
        </Button>
        <Button
          disabled={!action.available("subscriptions.deliver")}
          onPress={() => action.act("subscriptions.deliver", { id: s.id, limit: 30 })}
        >
          投递订阅
        </Button>
        <Button
          disabled={!action.available("subscriptions.delete")}
          onPress={() =>
            confirmRemove("删除订阅", () =>
              action.act("subscriptions.delete", {
                id: s.id,
                expectedRevision: s.revision,
              }),
            )
          }
        >
          删除订阅
        </Button>
        <Button
          disabled={!action.available("subscriptions.recover_poll")}
          onPress={() =>
            action.act("subscriptions.recover_poll", { id: s.id, expectedRevision: s.revision })
          }
        >
          恢复中断轮询
        </Button>
        <Button
          disabled={!action.available("subscriptions.reconcile_deliveries")}
          onPress={() => action.act("subscriptions.reconcile_deliveries", { id: s.id, limit: 100 })}
        >
          核验未知订阅投递
        </Button>
      </Row>
      {s.mode === "push" && (
        <>
          <Input label={`推送条目标题：${s.sourceId}`} value={title} onChange={setTitle} />
          <Input label={`推送条目正文：${s.sourceId}`} value={body} onChange={setBody} multiline />
          <Button
            disabled={!title.trim() || !s.enabled || !action.available("subscriptions.push")}
            onPress={() =>
              action.act(
                "subscriptions.push",
                {
                  id: s.id,
                  key: requestKey("push"),
                  items: [
                    {
                      id: requestKey("item"),
                      title,
                      body,
                      time: new Date().toISOString(),
                      attachments: [],
                    },
                  ],
                },
                () => setTitle(""),
              )
            }
          >
            推送条目入库
          </Button>
        </>
      )}
      <Feedback {...items} />
      {items.navigation}
      {(items.data ?? []).map((i) => {
        const signature = health.data?.find((h) => h.id === i.id)?.signature;
        const stateAvailable =
          !!signature &&
          !health.loading &&
          !health.error &&
          action.available("subscriptions.item_state");
        return (
          <Card key={i.id}>
            <Text style={styles.text}>{i.title}</Text>
            <Text style={styles.text}>{i.body}</Text>
            <Text style={styles.muted}>
              {i.time} · {i.attachments.length} 个附件
            </Text>
            <Row>
              <Button
                disabled={!stateAvailable}
                onPress={() =>
                  action.act("subscriptions.item_state", {
                    id: s.id,
                    itemId: i.id,
                    signature,
                    read: !i.read,
                  })
                }
              >
                {i.read ? "标为未读" : "标为已读"}
              </Button>
              <Button
                disabled={!stateAvailable}
                onPress={() =>
                  action.act("subscriptions.item_state", {
                    id: s.id,
                    itemId: i.id,
                    signature,
                    settled: !i.settled,
                  })
                }
              >
                {i.settled ? "恢复条目" : "标为已处理"}
              </Button>
            </Row>
            {!signature && (
              <Text style={styles.muted}>
                当前投递页没有此条目的来源签名，请翻页定位后再修改状态。
              </Text>
            )}
          </Card>
        );
      })}
      <Feedback {...health} />
      {health.navigation}
      {(health.data ?? []).map((h) => (
        <Text key={h.id} style={styles.muted}>
          投递 {h.id}：{h.status}
        </Text>
      ))}
      <Feedback {...groups} />
      {groups.navigation}
      {(groups.data ?? []).map((g) => (
        <Text key={g.key} style={styles.muted}>
          分组 {g.key}：{g.items.map((i) => i.title).join("、")}
        </Text>
      ))}
      <Feedback {...destinations} />
      {destinations.navigation}
      {(destinations.data ?? []).map((d) => (
        <Text key={`${d.id}/${d.signature}/${d.destination}`} style={styles.muted}>
          目的地 {d.destination} · {d.id} · {d.status} · 回执 {d.receiptId ?? "无"}
        </Text>
      ))}
      <Feedback {...action} />
    </Card>
  );
}
