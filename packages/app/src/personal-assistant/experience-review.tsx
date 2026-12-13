/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Versioned review lifecycle controls. */
import { useState } from "react";
import type {
  OwnerReview,
  ReviewComment,
  ReviewCommentEvent,
  ReviewInvite,
  ReviewSnapshot,
} from "@getpaseo/protocol/personal-experience";
import { HtmlPreview } from "@/personal-experience/HtmlPreview";
import { usePersonaAction, usePersonaQuery } from "./context";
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
import { safePortal } from "./experience-sharing";
// oxlint-disable-next-line complexity -- Snapshot, invite and owner-thread capability guards.
export function ReviewDetail({ id, portal }: { id: string; portal?: string | null }) {
  const detail = usePersonaQuery<OwnerReview>("personal-experience", "getReview", { id });
  const events = usePersonaQuery<ReviewCommentEvent[]>("personal-experience", "reviewEvents", {
    reviewId: id,
  });
  const snapshots = usePersonaQuery<ReviewSnapshot[]>("personal-experience", "listReviews");
  const action = usePersonaAction("personal-experience");
  const [label, setLabel] = useState("");
  const [permission, setPermission] = useState("read");
  const [password, setPassword] = useState("");
  const [invite, setInvite] = useState<ReviewInvite & { token: string }>();
  const [sectionId, setSection] = useState("");
  const [parent, setParent] = useState<string>();
  const [body, setBody] = useState("");
  const [quote, setQuote] = useState("");
  const [visibility, setVisibility] = useState("public");
  const url = safePortal(portal);
  const enabled =
    detail.data &&
    !detail.data.revoked &&
    detail.data.expiresAt > Date.now() &&
    !detail.loading &&
    !detail.error;
  const section = sectionId || detail.data?.sections[0]?.id;
  return (
    <Panel title="评审快照、线程与邀请">
      <Feedback {...detail} />
      {url ? (
        <Text selectable style={styles.text}>
          外部评审入口：{url}
        </Text>
      ) : (
        <Text style={styles.muted}>来源未配置外部评审地址。</Text>
      )}
      {detail.data && (
        <>
          <Text style={styles.text}>
            {detail.data.title} · 前序快照 {detail.data.supersedesSnapshotId ?? "无"}
          </Text>
          {detail.data.sections.map((s) => (
            <Card key={s.id}>
              <Text style={styles.text}>{s.title}</Text>
              {s.kind === "html" ? (
                <HtmlPreview html={s.html ?? ""} title={s.title} />
              ) : (
                Object.entries(s.values).map(([key, value]) => (
                  <Text key={key} style={styles.text}>
                    {key}：{String(value)}
                  </Text>
                ))
              )}
            </Card>
          ))}
          <Input label="邀请名称" value={label} onChange={setLabel} />
          <Choices
            label="评审邀请权限"
            value={permission}
            values={[
              ["read", "只读"],
              ["comment", "可评论"],
            ]}
            onChange={setPermission}
          />
          <Input label="邀请密码（可选，至少8位）" value={password} onChange={setPassword} secret />
          <Button
            disabled={
              !enabled ||
              !label.trim() ||
              (!!password && password.length < 8) ||
              !action.available("createInvite")
            }
            onPress={() =>
              action.act<ReviewInvite & { token: string }>(
                "createInvite",
                {
                  reviewId: id,
                  label,
                  permission,
                  expiresAt: Math.min(detail.data!.expiresAt, Date.now() + 86400000),
                  ...(password ? { password } : {}),
                },
                (r) => {
                  setInvite(r);
                  setPassword("");
                },
              )
            }
          >
            创建评审邀请
          </Button>
          {invite && (
            <>
              <Text selectable style={styles.text}>
                邀请令牌（仅本次展示）：{invite.token}
              </Text>
              {url && (
                <Text selectable style={styles.text}>
                  评审链接：{url}#token={encodeURIComponent(invite.token)}
                </Text>
              )}
            </>
          )}
          {detail.data.invites.map((i) => (
            <Row key={i.id}>
              <Text style={styles.muted}>
                {i.label} · {i.permission} · {i.revoked ? "已撤销" : "有效"} ·{" "}
                {i.passwordProtected ? "密码保护" : "无密码"}
              </Text>
              <Button
                disabled={i.revoked || !action.available("revokeInvite")}
                onPress={() => action.act("revokeInvite", { reviewId: id, inviteId: i.id })}
              >
                撤销邀请：{i.label}
              </Button>
            </Row>
          ))}
          <Choices
            label="评论快照章节"
            value={section ?? ""}
            values={detail.data.sections.map((s) => [s.id, s.title] as const)}
            onChange={(v) => {
              setSection(v);
              setParent(undefined);
            }}
          />
          {parent && (
            <Row>
              <Text style={styles.muted}>回复线程：{parent}</Text>
              <Button onPress={() => setParent(undefined)}>改为新评论</Button>
            </Row>
          )}
          <Input label="评审评论正文" value={body} onChange={setBody} multiline />
          <Input label="引用原文（可选）" value={quote} onChange={setQuote} multiline />
          <Choices
            label="评论可见范围"
            value={visibility}
            values={[
              ["public", "公开"],
              ["internal", "内部"],
            ]}
            onChange={setVisibility}
          />
          <Button
            disabled={!enabled || !section || !body.trim() || !action.available("ownerComment")}
            onPress={() =>
              action.act(
                "ownerComment",
                {
                  reviewId: id,
                  sectionId: section,
                  clientSubmitId: requestKey("comment"),
                  body,
                  visibility,
                  ...(parent ? { parentId: parent } : {}),
                  ...(quote.trim() ? { quote: { text: quote } } : {}),
                },
                () => {
                  setBody("");
                  setQuote("");
                  setParent(undefined);
                },
              )
            }
          >
            提交评审评论
          </Button>
          {detail.data.comments.map((c) => (
            <Card key={c.id}>
              <Text style={styles.text}>
                {c.author}（{c.authorRole ?? "reviewer"}）· {c.visibility ?? "public"} ·{" "}
                {c.parentId ? `回复 ${c.parentId}` : "新线程"}：{c.body}
              </Text>
              {c.quote && <Text style={styles.muted}>引用：{c.quote.text}</Text>}
              <Button
                disabled={!enabled}
                onPress={() => {
                  setSection(c.sectionId);
                  setParent(c.id);
                }}
              >
                回复评论：{c.id}
              </Button>
              <CommentResolution
                key={`${c.id}/${c.revision}`}
                reviewId={id}
                comment={c}
                snapshots={snapshots.data ?? []}
                enabled={!!enabled}
              />
            </Card>
          ))}
          <Button
            disabled={detail.data.revoked || !action.available("revokeReview")}
            onPress={() => confirmRemove("撤销整个评审", () => action.act("revokeReview", { id }))}
          >
            撤销评审快照
          </Button>
        </>
      )}
      <Feedback {...events} />
      {(events.data ?? []).map((e) => (
        <Text key={e.id} style={styles.muted}>
          事件 {e.kind} · {e.actorRole} · 评论 {e.commentId} · {e.toStatus ?? ""} · {e.note ?? ""} ·
          快照 {e.refSnapshotId ?? "无"}
        </Text>
      ))}
      <Feedback {...action} />
    </Panel>
  );
}
function CommentResolution({
  reviewId,
  comment: c,
  snapshots,
  enabled,
}: {
  reviewId: string;
  comment: ReviewComment;
  snapshots: ReviewSnapshot[];
  enabled: boolean;
}) {
  const [status, setStatus] = useState<string>(c.status);
  const [note, setNote] = useState(c.resolutionNote ?? "");
  const [snapshotId, setSnapshot] = useState(c.resolvedInSnapshotId ?? "");
  const action = usePersonaAction("personal-experience");
  return (
    <>
      <Choices
        label={`评论状态：${c.id}`}
        value={status}
        values={[
          ["open", "开放"],
          ["in_progress", "处理中"],
          ["resolved", "已解决"],
          ["wontfix", "不处理"],
        ]}
        onChange={setStatus}
      />
      <Input label={`解决说明：${c.id}`} value={note} onChange={setNote} multiline />
      <Choices
        label={`解决所在快照：${c.id}`}
        value={snapshotId}
        values={[["", "不关联快照"], ...snapshots.map((s) => [s.id, s.title] as const)]}
        onChange={setSnapshot}
      />
      <Button
        disabled={!enabled || !action.available("resolveComment")}
        onPress={() =>
          action.act("resolveComment", {
            reviewId,
            commentId: c.id,
            expectedRevision: c.revision,
            status,
            ...(note ? { resolutionNote: note } : {}),
            ...(snapshotId ? { resolvedInSnapshotId: snapshotId } : {}),
          })
        }
      >
        保存评论状态：{c.id}
      </Button>
      <Feedback {...action} />
    </>
  );
}
