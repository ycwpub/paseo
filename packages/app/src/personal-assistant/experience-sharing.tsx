/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Explicit source/version-bound shares. */
import { useState } from "react";
import { Linking } from "react-native";
import type { AssistantShareView } from "@getpaseo/protocol/personal-experience";
import { usePersonaAction, usePersonaQuery } from "./context";
import { Button, Card, Feedback, Input, Panel, Text, styles } from "./ui";
interface ShareSource {
  conversationId: string;
  version: string;
  trusted: boolean;
  protected: boolean;
  title: string;
  replies: { id: string; role: string; text: string; protected: boolean }[];
}
export interface ExperienceInfo {
  canSend: boolean;
  reviewPortalUrl?: string | null;
  sharePortalUrl?: string | null;
}
export function safePortal(raw?: string | null): string | undefined {
  if (!raw) return;
  try {
    const url = new URL(raw);
    if (url.protocol === "https:" && !url.username && !url.password) return url.href;
  } catch {
    /* Invalid host-supplied URL is not rendered as a link. */
  }
}
// User-openable public share page URL, derived from the host share endpoint
// origin. The token travels only in the URL fragment and never reaches the origin.
export function sharePageUrl(raw?: string | null, token?: string): string | undefined {
  if (!raw || !token) return;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password) return;
    return `${url.origin}/persona-shares#token=${encodeURIComponent(token)}`;
  } catch {
    /* Invalid host-supplied URL is not rendered as a link. */
  }
}
function canShareSource(state: { data?: ShareSource; error: string; loading: boolean }): boolean {
  return (
    !!state.data &&
    state.data.trusted === true &&
    state.data.protected === false &&
    !state.loading &&
    !state.error
  );
}

function shareCreateInput(
  conversationId: string,
  version: string,
  replyId?: string,
  password?: string,
) {
  return {
    conversationId,
    expectedSourceVersion: version,
    kind: replyId ? "reply" : "conversation",
    ...(replyId ? { replyId } : {}),
    expiresAt: Date.now() + 86400000,
    ...(password ? { password } : {}),
  };
}

export function AssistantSharing({ info }: { info?: ExperienceInfo }) {
  const [conversation, setConversation] = useState("");
  const [lookup, setLookup] = useState("");
  const [share, setShare] = useState<{ id: string; token: string }>();
  const [token, setToken] = useState("");
  const [readToken, setReadToken] = useState("");
  const [revoked, setRevoked] = useState(false);
  const [password, setPassword] = useState("");
  const source = usePersonaQuery<ShareSource>(
    "personal-experience",
    "shares.source",
    { conversationId: lookup },
    !!lookup,
  );
  const read = usePersonaQuery<AssistantShareView>(
    "personal-experience",
    "shares.read",
    { token: readToken },
    !!readToken,
  );
  const action = usePersonaAction("personal-experience");
  const eligible = canShareSource(source);
  const create = (replyId?: string) =>
    action.act<{ id: string; token: string }>(
      "shares.create",
      shareCreateInput(lookup, source.data!.version, replyId, password),
      (s) => {
        setShare(s);
        setRevoked(false);
        setPassword("");
      },
    );
  const portal = safePortal(info?.sharePortalUrl);
  const passwordInvalid = !!password && password.length < 8;
  const pageLink = sharePageUrl(portal, share?.token);
  return (
    <Panel title="助手会话快照分享">
      <Input label="分享来源会话 ID" value={conversation} onChange={setConversation} />
      <Button disabled={!conversation.trim()} onPress={() => setLookup(conversation.trim())}>
        读取权威分享来源
      </Button>
      <Feedback {...source} />
      {source.data && (
        <>
          <Text style={styles.text}>
            {source.data.title} · 来源版本 {source.data.version}
          </Text>
          {!eligible && <Text style={styles.error}>来源未可信、受保护或正在刷新，不能分享。</Text>}
          <Input label="分享密码（可选，至少8位）" value={password} onChange={setPassword} secret />
          <Button
            disabled={!eligible || passwordInvalid || !action.available("shares.create")}
            onPress={() => create()}
          >
            分享整个会话快照（一日）
          </Button>
          {source.data.replies
            .filter((r) => !r.protected)
            .map((r) => (
              <Card key={r.id}>
                <Text style={styles.text}>
                  {r.role}：{r.text}
                </Text>
                <Button
                  disabled={!eligible || passwordInvalid || !action.available("shares.create")}
                  onPress={() => create(r.id)}
                >
                  分享单条回复：{r.id}
                </Button>
              </Card>
            ))}
        </>
      )}
      {share && (
        <Card>
          <Text selectable style={styles.text}>
            分享令牌（仅本次展示）：{share.token}
          </Text>
          <Text style={styles.muted}>
            快照 {share.id} · {revoked ? "已撤销" : "主机已创建"}
          </Text>
          {pageLink ? (
            <>
              <Text selectable style={styles.text}>
                公开分享页：{pageLink}
              </Text>
              <Button
                disabled={revoked || typeof Linking === "undefined"}
                onPress={() => void Linking.openURL(pageLink).catch(() => undefined)}
              >
                打开公开分享页并导出图片
              </Button>
              <Text style={styles.muted}>
                图片导出由服务端在公开分享页渲染为 SVG；令牌仅在 URL 片段中传递。
              </Text>
            </>
          ) : (
            <Text style={styles.muted}>来源未配置公开分享页地址，令牌仅能通过只读接口读取。</Text>
          )}
          <Button
            disabled={revoked || !action.available("shares.revoke")}
            onPress={() => action.act("shares.revoke", { id: share.id }, () => setRevoked(true))}
          >
            撤销分享快照
          </Button>
        </Card>
      )}
      {portal ? (
        <Text selectable style={styles.muted}>
          已配置只读端点：{portal}。公开分享页由该端点同源派生，令牌仅在 URL 片段中传递。
        </Text>
      ) : (
        <Text style={styles.muted}>来源未配置分享 HTTP 端点。</Text>
      )}
      <Input label="读取已有分享令牌" value={token} onChange={setToken} secret />
      <Button disabled={!/^[A-Za-z0-9_-]{43}$/.test(token)} onPress={() => setReadToken(token)}>
        读取分享快照
      </Button>
      <Feedback {...read} />
      {read.data && !read.error && !read.loading && (
        <Card>
          <Text style={styles.text}>
            {read.data.title} · 过期 {new Date(read.data.expiresAt).toLocaleString()}
          </Text>
          {read.data.replies.map((r) => (
            <Text key={r.id} style={styles.text}>
              {r.role}：{r.text}
            </Text>
          ))}
        </Card>
      )}
      <Feedback {...action} />
    </Panel>
  );
}
