/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Structured forms use non-memoized controls and entity-specific actions. */
import { useState } from "react";
import type {
  ConfiguredSource,
  ConnectorSyncResultSchema,
} from "@getpaseo/protocol/connector-runtime";
import type { z } from "zod";
import { usePersona, usePersonaAction, usePersonaQuery } from "./context";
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
import { requestKey } from "./rpc";
import { SourceQueries } from "./source-queries";
export function Connectors() {
  const { capabilities } = usePersona();
  const list = usePersonaQuery<ConfiguredSource[]>("connector-runtime", "list");
  const action = usePersonaAction("connector-runtime");
  const [kind, setKind] = useState("mail");
  const [account, setAccount] = useState("");
  const [credential, setCredential] = useState("");
  const [mailboxes, setMailboxes] = useState("INBOX");
  const [baseUrl, setBaseUrl] = useState("");
  const [databasePath, setDatabasePath] = useState("");
  const [connectorId, setConnectorId] = useState("");
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [quote, setQuote] = useState("");
  const [note, setNote] = useState("");
  const installed = capabilities[kind] === true;
  function configure(enabled: boolean) {
    const configuredId = connectorId || requestKey("source");
    setConnectorId(configuredId);
    let settings: Record<string, string | string[]>;
    if (kind === "mail")
      settings = {
        mailboxes: mailboxes
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      };
    else if (kind === "github") settings = baseUrl ? { baseUrl } : {};
    else settings = { databasePath };
    void action.act(
      "configure",
      {
        connectorId: configuredId,
        kind,
        account,
        enabled,
        ...(credential ? { credentialRef: credential } : {}),
        settings,
      },
      () => setConnectorId(""),
    );
  }
  return (
    <>
      <Panel title="来源设置">
        <Choices
          label="来源类型"
          value={kind}
          onChange={setKind}
          values={[
            ["mail", "邮箱"],
            ["github", "GitHub"],
            ["imessage", "iMessage"],
          ]}
        />
        <Input label="来源账户" value={account} onChange={setAccount} />
        <Input label="凭据引用（不输入令牌）" value={credential} onChange={setCredential} />
        {kind === "mail" && (
          <Input label="邮箱文件夹（逗号分隔）" value={mailboxes} onChange={setMailboxes} />
        )}
        {kind === "github" && (
          <Input label="GitHub API 地址（可选）" value={baseUrl} onChange={setBaseUrl} />
        )}
        {kind === "imessage" && (
          <Input label="iMessage 数据库路径" value={databasePath} onChange={setDatabasePath} />
        )}
        <Row>
          <Button
            disabled={
              !account.trim() ||
              (kind === "imessage" && !databasePath.trim()) ||
              !action.available("configure")
            }
            onPress={() => configure(false)}
          >
            保存来源配置
          </Button>
          <Button
            disabled={!installed || !account.trim() || !action.available("configure")}
            onPress={() => configure(true)}
          >
            保存并启用来源
          </Button>
        </Row>
        <Text style={styles.muted}>
          {installed
            ? "主机已提供此来源适配器，凭据由主机解析。"
            : "主机未安装此来源适配器。可以保存停用配置，不能启用或同步。"}
        </Text>
        <Feedback {...action} />
        <Feedback {...list} />
        <Empty count={list.data?.length ?? 0} />
        {(list.data ?? []).map((s) => (
          <Source
            key={`${s.connectorId}-${s.revision}`}
            source={s}
            edit={() => {
              setKind(s.kind);
              setAccount(s.account);
              setCredential(s.credentialRef ?? "");
              setConnectorId(s.connectorId);
              setMailboxes(
                Array.isArray(s.settings.mailboxes) ? s.settings.mailboxes.join(", ") : "INBOX",
              );
              setBaseUrl(String(s.settings.baseUrl ?? ""));
              setDatabasePath(String(s.settings.databasePath ?? ""));
            }}
          />
        ))}
      </Panel>
      <MailComposer />
      <Panel title="浏览器采集">
        <Input label="采集网址" value={url} onChange={setUrl} />
        <Input label="采集标题" value={title} onChange={setTitle} />
        <Input label="引用原文" value={quote} onChange={setQuote} multiline />
        <Input label="采集笔记" value={note} onChange={setNote} multiline />
        <Button
          disabled={
            !/^https?:\/\//.test(url) || !capabilities.browserCapture || !action.available("submit")
          }
          onPress={() =>
            action.act(
              "submit",
              {
                batchId: requestKey("capture"),
                drafts: [
                  {
                    id: requestKey("draft"),
                    url,
                    title,
                    quote,
                    note,
                    createdAt: Date.now(),
                  },
                ],
              },
              () => {
                setUrl("");
                setQuote("");
                setNote("");
              },
            )
          }
        >
          提交采集到收件箱
        </Button>
        <Text style={styles.muted}>手动引用采集，不代表浏览器自动抓取或扩展已经连接。</Text>
      </Panel>
    </>
  );
}
function MailComposer() {
  const { capabilities } = usePersona();
  const action = usePersonaAction("connector-runtime");
  const [connectorId, setConnectorId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [inReplyTo, setInReplyTo] = useState("");
  const [reply, setReply] = useState(false);
  const [requireApproval, setRequireApproval] = useState(true);
  const recipients = to
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  const subjectValue = reply && !/^re:\s*/i.test(subject) ? `Re: ${subject}` : subject;
  const valid = connectorId.trim() && from.trim() && recipients.length > 0 && subjectValue.trim();
  function compose(enabled: boolean) {
    const approval = enabled
      ? {
          approvalId: requestKey("mail-approval"),
          summary: `Send mail to ${recipients.join("; ")}: ${subjectValue}`,
          decidedBy: "user",
          decidedAt: Date.now(),
        }
      : undefined;
    return action.act(
      "sendMail",
      {
        connectorId,
        operationId: requestKey("mail"),
        from,
        to: recipients,
        subject: subjectValue,
        text: body,
        ...(inReplyTo.trim() ? { inReplyTo: inReplyTo.trim() } : {}),
        ...(approval ? { approval } : {}),
      },
      () => {
        setTo("");
        setSubject("");
        setBody("");
        setInReplyTo("");
      },
    );
  }
  return (
    <Panel title="邮件撰写与回复">
      <Text style={styles.muted}>
        每条消息都携带发送审批引用；开启「发送前审批」后由 owner/model
        决策，模型不得未经决策直接外发。
      </Text>
      <Input label="邮件来源 ID（connectorId）" value={connectorId} onChange={setConnectorId} />
      <Input label="发件人（From）" value={from} onChange={setFrom} />
      <Input label="收件人（逗号分隔）" value={to} onChange={setTo} />
      <Input label="主题" value={subject} onChange={setSubject} />
      <Input label="正文" value={body} onChange={setBody} multiline />
      <Input label="回复 Message-ID（可选）" value={inReplyTo} onChange={setInReplyTo} />
      <Choices
        label="回复模式"
        value={reply ? "reply" : "new"}
        values={[
          ["new", "新邮件"],
          ["reply", "回复（Re:）"],
        ]}
        onChange={(value) => setReply(value === "reply")}
      />
      <Choices
        label="发送审批"
        value={requireApproval ? "on" : "off"}
        values={[
          ["on", "发送前审批（引用 owner/model 决策）"],
          ["off", "直接发送（不携带审批引用）"],
        ]}
        onChange={(value) => setRequireApproval(value === "on")}
      />
      <Button
        disabled={!valid || capabilities.mailSend !== true || !action.available("sendMail")}
        onPress={() => compose(requireApproval)}
      >
        撰写并发送
      </Button>
      <Feedback {...action} />
      {capabilities.mailSend !== true && (
        <Text style={styles.muted}>主机未提供已授权邮件发送服务，不能外发。</Text>
      )}
    </Panel>
  );
}
function Source({ source: s, edit }: { source: ConfiguredSource; edit(): void }) {
  const { capabilities } = usePersona();
  const action = usePersonaAction("connector-runtime");
  const [sync, setSync] = useState<z.infer<typeof ConnectorSyncResultSchema>>();
  return (
    <Card>
      <Text style={styles.text}>
        {s.kind} · {s.account} · {s.enabled ? "已启用" : "已停用"}
      </Text>
      <Text style={styles.muted}>
        {s.connectorId} · 修订 {s.revision ?? "无"} · 凭据 {s.credentialRef ? "已引用" : "未配置"}
      </Text>
      <Row>
        <Button onPress={edit}>编辑来源</Button>
        <Button
          disabled={!s.enabled || !capabilities[s.kind] || !action.available("sync")}
          onPress={() =>
            action.act<z.infer<typeof ConnectorSyncResultSchema>>(
              "sync",
              { connectorId: s.connectorId, maxPages: 10 },
              setSync,
            )
          }
        >
          同步来源
        </Button>
        <Button
          disabled={!action.available("revoke")}
          onPress={() =>
            confirmRemove("撤销来源配置", () =>
              action.act("revoke", { connectorId: s.connectorId }),
            )
          }
        >
          撤销来源
        </Button>
      </Row>
      {sync && (
        <Text style={styles.text}>
          同步 {sync.pages} 页 · 新增 {sync.ingested} · 重放 {sync.replayed} ·{" "}
          {sync.hasMore ? "仍有下一页，请继续同步" : "本次扫描结束"}
        </Text>
      )}
      <Feedback {...action} />
      <SourceQueries source={s} />
    </Card>
  );
}
