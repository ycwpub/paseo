/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Explicit delivery controls. */
import { useState } from "react";
import type {
  ExperienceAction,
  ExperienceSubmission,
} from "@getpaseo/protocol/personal-experience";
import { usePersona, usePersonaAction, usePersonaQuery } from "./context";
import { Button, Card, Feedback, Row, Text, styles } from "./ui";
export function SubmissionHistory({ cardId }: { cardId: string }) {
  const list = usePersonaQuery<ExperienceSubmission[]>("personal-experience", "listSubmissions", {
    cardId,
  });
  return (
    <>
      <Text style={styles.muted}>全部提交记录（保存不等于已交付）</Text>
      <Feedback {...list} />
      {(list.data ?? []).map((s) => (
        <SubmissionDelivery key={s.id} submission={s} />
      ))}
    </>
  );
}
function SubmissionDelivery({ submission: s }: { submission: ExperienceSubmission }) {
  const action = usePersonaAction("personal-experience");
  const { refresh, openAgent } = usePersona();
  const [registered, setRegistered] = useState<ExperienceAction>();
  // One delivery intent per persisted submission, including after navigation or reload.
  const clientActionId = s.id;
  const read = usePersonaQuery<ExperienceAction>(
    "personal-experience",
    "actions.get",
    { id: registered?.id },
    !!registered,
  );
  const delivery = read.data?.id === registered?.id ? read.data : registered;
  const retryable = delivery && ["pending", "retryable"].includes(delivery.state);
  return (
    <Card>
      <Text style={styles.text}>
        {s.id} · {new Date(s.createdAt).toLocaleString()} · {s.delivery}
      </Text>
      {Object.entries(s.values).map(([key, v]) => (
        <Text key={key} style={styles.text}>
          {key}：{String(v)}
        </Text>
      ))}
      {!registered && (
        <Button
          disabled={!action.available("actions.register")}
          onPress={() =>
            action.act<ExperienceAction>(
              "actions.register",
              { submissionId: s.id, clientActionId },
              setRegistered,
            )
          }
        >
          登记交付：{s.id}
        </Button>
      )}
      {delivery && (
        <>
          <Text style={styles.text}>
            交付 {delivery.id} · {delivery.state} · 尝试 {delivery.attempts}
          </Text>
          <Row>
            <Button
              disabled={!retryable || !action.available("actions.deliver")}
              onPress={() =>
                action.act<ExperienceAction>("actions.deliver", { id: delivery.id }, setRegistered)
              }
            >
              交付到原助手
            </Button>
            <Button onPress={refresh}>刷新交付状态</Button>
            <Button
              disabled={
                !["pending", "retryable"].includes(delivery.state) ||
                !action.available("actions.cancel")
              }
              onPress={() =>
                action.act<ExperienceAction>("actions.cancel", { id: delivery.id }, setRegistered)
              }
            >
              取消未交付动作
            </Button>
          </Row>
          <Button
            disabled={!delivery.conversationId}
            onPress={() => openAgent(delivery.conversationId)}
          >
            打开原助手会话与权限
          </Button>
          {delivery.state === "unknown" && (
            <Text style={styles.error}>
              结果未知，请在原会话核验；禁止盲目重试。此处不创建第二套审批。
            </Text>
          )}
        </>
      )}
      <Feedback {...read} />
      <Feedback {...action} />
    </Card>
  );
}
