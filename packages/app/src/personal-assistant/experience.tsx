/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-new-object-as-prop -- Structured cards use non-memoized controls and local avatar preferences. */
import { useState } from "react";
import type {
  ExperienceCard,
  ExperienceValues,
  ExperienceFieldSchema,
  ReviewSnapshot,
} from "@getpaseo/protocol/personal-experience";
import type { z } from "zod";
import { HtmlPreview } from "@/personal-experience/HtmlPreview";
import { ExperienceSettings } from "./experience-settings";
import { AssistantSharing, type ExperienceInfo } from "./experience-sharing";
import { SubmissionHistory } from "./experience-delivery";
import { ReviewDetail } from "./experience-review";
import { usePersonaAction, usePersonaQuery } from "./context";
import { Button, Card, Choices, Feedback, Input, Panel, Row, Text, styles } from "./ui";
import { requestKey } from "./rpc";
// oxlint-disable-next-line complexity -- Independent demo, card and review guards keep this page declarative.
export function Experience() {
  const [demo, setDemo] = useState(false);
  const [conversation, setConversation] = useState("");
  const [lookup, setLookup] = useState("");
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState("form");
  const [label, setLabel] = useState("");
  const [fieldKind, setFieldKind] = useState("text");
  const [options, setOptions] = useState("");
  const [required, setRequired] = useState("yes");
  const [fields, setFields] = useState<z.infer<typeof ExperienceFieldSchema>[]>([]);
  const choiceOptions = options
    .split("\n")
    .map((o) => o.trim())
    .filter(Boolean);
  const validField =
    !!label.trim() &&
    (fieldKind !== "choice" ||
      (choiceOptions.length > 0 && new Set(choiceOptions).size === choiceOptions.length));
  const buildField = () => ({
    id: `field_${fields.length + 1}`,
    label,
    required: required === "yes",
    kind: fieldKind as "text" | "choice" | "toggle",
    ...(fieldKind === "choice" ? { options: choiceOptions } : {}),
  });
  const [html, setHtml] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [reviewTitle, setReviewTitle] = useState("");
  const [reviewId, setReviewId] = useState("");
  const [supersedes, setSupersedes] = useState("");
  const info = usePersonaQuery<ExperienceInfo>("personal-experience", "info", {}, !demo);
  const cards = usePersonaQuery<ExperienceCard[]>(
    "personal-experience",
    "listCards",
    { conversationId: lookup },
    !!lookup && !demo,
  );
  const reviews = usePersonaQuery<ReviewSnapshot[]>(
    "personal-experience",
    "listReviews",
    {},
    !demo,
  );
  const action = usePersonaAction("personal-experience");
  return (
    <>
      <Panel title="体验、卡片与分享">
        <Text style={styles.muted}>
          {demo
            ? "隔离本地演示，不读写主机、不发送消息"
            : "主机真实数据。卡片提交仅存本地服务，不发送到 Agent。"}
        </Text>
        <Button
          disabled={!demo && (info.loading || cards.loading || reviews.loading || action.busy)}
          onPress={() => {
            setDemo((v) => !v);
            setSelected([]);
            setReviewId("");
          }}
        >
          {demo ? "退出隔离演示" : "进入隔离演示"}
        </Button>
        {demo ? (
          <Demo />
        ) : (
          <>
            <ExperienceSettings />
            <Feedback {...info} />
            <Input label="卡片所属会话 ID" value={conversation} onChange={setConversation} />
            <Button
              disabled={!conversation.trim()}
              onPress={() => {
                setLookup(conversation);
                setSelected([]);
              }}
            >
              读取会话卡片
            </Button>
            <Input label="新卡片标题" value={title} onChange={setTitle} />
            <Choices
              label="卡片类型"
              value={kind}
              values={[
                ["form", "表单"],
                ["live", "状态卡"],
                ["html", "HTML 预览"],
              ]}
              onChange={setKind}
            />
            {kind === "form" && (
              <>
                <Input label="表单字段标签" value={label} onChange={setLabel} />
                <Choices
                  label="新字段类型"
                  value={fieldKind}
                  values={[
                    ["text", "文字字段"],
                    ["choice", "选择字段"],
                    ["toggle", "开关字段"],
                  ]}
                  onChange={setFieldKind}
                />
                <Choices
                  label="新字段是否必填"
                  value={required}
                  values={[
                    ["yes", "必填"],
                    ["no", "选填"],
                  ]}
                  onChange={setRequired}
                />
                {fieldKind === "choice" && (
                  <Input label="选项（每行一个）" value={options} onChange={setOptions} multiline />
                )}
                <Button
                  disabled={!validField || fields.length >= 50}
                  onPress={() => {
                    setFields((v) => [...v, buildField()]);
                    setLabel("");
                    setOptions("");
                  }}
                >
                  添加表单字段
                </Button>
                {fields.map((f) => (
                  <Text key={f.id} style={styles.text}>
                    {f.label} · {f.kind} · {f.required ? "必填" : "选填"}
                  </Text>
                ))}
                <Button disabled={!fields.length} onPress={() => setFields((v) => v.slice(0, -1))}>
                  移除最后字段
                </Button>
              </>
            )}
            {kind === "html" && (
              <Input label="静态 HTML" value={html} onChange={setHtml} multiline />
            )}
            <Button
              disabled={
                !lookup ||
                !title.trim() ||
                (kind === "form" && !fields.length && !validField) ||
                (kind === "html" && !html.trim()) ||
                !action.available("createCard")
              }
              onPress={() =>
                action.act(
                  "createCard",
                  {
                    conversationId: lookup,
                    title,
                    kind,
                    values: kind === "live" ? { status: "待更新" } : {},
                    ...(kind === "form"
                      ? {
                          fields: fields.length ? fields : [buildField()],
                        }
                      : {}),
                    ...(kind === "html" ? { html, htmlTier: "static" } : {}),
                  },
                  () => setTitle(""),
                )
              }
            >
              创建体验卡片
            </Button>
            <Feedback {...cards} />
            {(cards.data ?? []).map((c) => (
              <Card key={c.id}>
                <ExperienceCardView card={c} />
                <Button
                  variant={selected.includes(c.id) ? "secondary" : "ghost"}
                  onPress={() =>
                    setSelected((ids) =>
                      ids.includes(c.id) ? ids.filter((id) => id !== c.id) : [...ids, c.id],
                    )
                  }
                >
                  {selected.includes(c.id) ? "移出评审快照" : "加入评审快照"}
                </Button>
              </Card>
            ))}
            <Input label="外部评审标题" value={reviewTitle} onChange={setReviewTitle} />
            <Choices
              label="前序评审快照（可选）"
              value={supersedes}
              values={[
                ["", "新建快照"],
                ...(reviews.data ?? []).map((r) => [r.id, r.title] as const),
              ]}
              onChange={setSupersedes}
            />
            <Button
              disabled={
                !selected.length || !reviewTitle.trim() || !action.available("createReview")
              }
              onPress={() =>
                action.act<ReviewSnapshot>(
                  "createReview",
                  {
                    title: reviewTitle,
                    cardIds: selected,
                    expiresAt: Date.now() + 86400000,
                    ...(supersedes ? { supersedesSnapshotId: supersedes } : {}),
                  },
                  (r) => {
                    setReviewId(r.id);
                    setSelected([]);
                  },
                )
              }
            >
              创建一日评审快照
            </Button>
            <Feedback {...reviews} />
            {(reviews.data ?? []).map((r) => (
              <Card key={r.id}>
                <Text style={styles.text}>
                  {r.title} · {r.revoked ? "已撤销" : "有效"} · 过期{" "}
                  {new Date(r.expiresAt).toLocaleString()}
                </Text>
                <Button onPress={() => setReviewId(r.id)}>查看评审：{r.title}</Button>
              </Card>
            ))}
            <Button
              disabled={!action.available("actions.recover")}
              onPress={() => action.act("actions.recover", {})}
            >
              恢复中断的交付记录
            </Button>
            <Text style={styles.muted}>
              发送与审批沿用原助手会话；卡片交付可从提交记录显式触发。
            </Text>
            <Feedback {...action} />
          </>
        )}
      </Panel>
      {!demo && <AssistantSharing info={info.data} />}
      {reviewId && !demo && (
        <ReviewDetail key={reviewId} id={reviewId} portal={info.data?.reviewPortalUrl} />
      )}
    </>
  );
}
function ExperienceCardView({ card: c }: { card: ExperienceCard }) {
  const action = usePersonaAction("personal-experience");
  const [values, setValues] = useState<ExperienceValues>(c.values);
  const requiredMissing = c.fields?.some(
    (f) => f.required && (values[f.id] === undefined || values[f.id] === ""),
  );
  return (
    <>
      <Text style={styles.text}>
        {c.title} · 修订 {c.revision}
      </Text>
      {c.kind === "html" && <HtmlPreview html={c.html ?? ""} title={c.title} />}
      {c.kind === "live" &&
        Object.entries(c.values).map(([key, value]) =>
          typeof value === "boolean" ? (
            <Choices
              key={key}
              label={`状态 ${key}`}
              value={values[key] === true ? "yes" : "no"}
              values={[
                ["yes", "是"],
                ["no", "否"],
              ]}
              onChange={(v) => setValues((old) => ({ ...old, [key]: v === "yes" }))}
            />
          ) : (
            <Input
              key={key}
              label={`状态 ${key}`}
              value={String(values[key] ?? value)}
              onChange={(v) =>
                setValues((old) => ({
                  ...old,
                  [key]: typeof value === "number" ? Number(v) : v,
                }))
              }
            />
          ),
        )}
      {c.kind === "form" &&
        c.fields?.map((f) => {
          if (f.kind === "choice")
            return (
              <Choices
                key={f.id}
                label={f.label}
                value={String(values[f.id] ?? "")}
                values={(f.options ?? []).map((o) => [o, o] as const)}
                onChange={(v) => setValues((old) => ({ ...old, [f.id]: v }))}
              />
            );
          if (f.kind === "toggle")
            return (
              <Choices
                key={f.id}
                label={f.label}
                value={values[f.id] === true ? "yes" : "no"}
                values={[
                  ["yes", "是"],
                  ["no", "否"],
                ]}
                onChange={(v) => setValues((old) => ({ ...old, [f.id]: v === "yes" }))}
              />
            );
          return (
            <Input
              key={f.id}
              label={f.label}
              value={String(values[f.id] ?? "")}
              onChange={(v) => setValues((old) => ({ ...old, [f.id]: v }))}
            />
          );
        })}
      <Row>
        {c.kind === "form" && (
          <Button
            disabled={requiredMissing || !action.available("submitCard")}
            onPress={() =>
              action.act("submitCard", {
                cardId: c.id,
                expectedRevision: c.revision,
                clientSubmitId: requestKey("submission"),
                values,
              })
            }
          >
            提交表单（仅服务内保存）
          </Button>
        )}
        {c.kind === "live" && (
          <Button
            disabled={!action.available("updateCard")}
            onPress={() =>
              action.act("updateCard", {
                cardId: c.id,
                expectedRevision: c.revision,
                values,
              })
            }
          >
            更新状态卡
          </Button>
        )}
      </Row>
      {c.submission && (
        <Text style={styles.muted}>
          已提交 · {c.submission.delivery} · {c.submission.id}
        </Text>
      )}
      {c.kind === "form" && <SubmissionHistory cardId={c.id} />}
      <Feedback {...action} />
    </>
  );
}
function Demo() {
  const [answer, setAnswer] = useState("");
  const [submitted, setSubmitted] = useState(false);
  return (
    <Card>
      <Text style={styles.text}>本地演示：安排下午</Text>
      <Choices
        label="演示活动"
        value={answer}
        values={[
          ["read", "阅读"],
          ["walk", "散步"],
        ]}
        onChange={setAnswer}
      />
      <Button disabled={!answer || submitted} onPress={() => setSubmitted(true)}>
        提交演示表单
      </Button>
      {submitted && <Text style={styles.muted}>演示已提交，仅此页面状态，未写入主机</Text>}
      <Text style={styles.text}>状态卡：演示进度 75%</Text>
      <HtmlPreview
        html="<h2>隔离演示</h2><p>此预览不能执行脚本或发送消息。</p>"
        title="隔离静态 HTML 演示"
      />
    </Card>
  );
}
