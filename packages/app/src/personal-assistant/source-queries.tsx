/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Source-specific form handlers. */
import { useState } from "react";
import type { ConfiguredSource, ConnectorCapability } from "@getpaseo/protocol/connector-runtime";
import { usePersona, usePersonaQuery } from "./context";
import { queryAvailable, validateRequest, errorMessage } from "./rpc";
import { Button, Card, Choices, Feedback, Input, Row, Text, styles } from "./ui";

export async function downloadArtifact(value: {
  name: string;
  mediaType: string;
  size: number;
  contentBase64: string;
  digest?: string;
}) {
  const bytes = Uint8Array.from(atob(value.contentBase64), (c) => c.charCodeAt(0));
  if (bytes.length !== value.size) throw new Error("Attachment size mismatch");
  if (value.digest) {
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    if (Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("") !== value.digest)
      throw new Error("Attachment digest mismatch");
  }
  const url = URL.createObjectURL(new Blob([bytes], { type: value.mediaType }));
  const link = document.createElement("a");
  link.href = url;
  link.download = value.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
interface Event {
  sourceItemId: string;
  title: string;
  text: string;
  attachments: { name: string; size: number; sourceRef?: string }[];
}
interface SearchResult {
  events?: Event[];
  hasMore?: boolean;
  beforeUid?: number;
  items?: { id: number; title: string; body?: string; url: string }[];
  total_count?: number;
  incomplete_results?: boolean;
}
// oxlint-disable-next-line complexity -- Independent source capability and paging guards.
export function SourceQueries({ source: s }: { source: ConfiguredSource }) {
  const { client, capabilities } = usePersona();
  const supported = usePersonaQuery<ConnectorCapability[]>(
    "connector-runtime",
    "sourceCapabilities",
    { connectorId: s.connectorId },
    s.enabled && !!capabilities[s.kind],
  );
  const available = (op: string) =>
    !supported.error &&
    supported.data?.includes(op as ConnectorCapability) &&
    queryAvailable("connector-runtime", op, capabilities);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [mailbox, setMailbox] = useState(
    String((s.settings.mailboxes as string[] | undefined)?.[0] ?? "INBOX"),
  );
  const [beforeUid, setBeforeUid] = useState<number>();
  const [page, setPage] = useState(1);
  const [url, setUrl] = useState("");
  const [thread, setThread] = useState("");
  const [ids, setIds] = useState("");
  const [settlement, setSettlement] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const folders = usePersonaQuery<{ folders: { path: string; name: string }[] }>(
    "connector-runtime",
    "search",
    { connectorId: s.connectorId, args: { operation: "folders" } },
    s.kind === "mail" && !!available("search"),
  );
  const results = usePersonaQuery<SearchResult>(
    "connector-runtime",
    "search",
    {
      connectorId: s.connectorId,
      args:
        s.kind === "mail"
          ? {
              operation: "messages",
              mailbox,
              query: search,
              limit: 50,
              ...(beforeUid ? { beforeUid } : {}),
            }
          : { query: search, page },
    },
    !!search && !!available("search"),
  );
  const threads = usePersonaQuery<{
    original: { title?: string; body?: string };
    comments: { id: number; body?: string }[];
    reviews: { id: number; body?: string }[];
    inlineReviews: { id: number; body?: string }[];
  }>(
    "connector-runtime",
    "threads",
    { connectorId: s.connectorId, args: { url: thread } },
    !!thread && !!available("threads"),
  );
  async function read(op: string, args: object) {
    if (busy || !available(op)) return;
    setBusy(true);
    setError("");
    try {
      const value = await client.personaQuery(
        "connector-runtime",
        op,
        validateRequest("connector-runtime", "query", op, { connectorId: s.connectorId, args }),
      );
      if (op === "files") await downloadArtifact(value as Parameters<typeof downloadArtifact>[0]);
      else
        setSettlement(
          Object.entries(value as Record<string, string>).map(([id, status]) => `${id}: ${status}`),
        );
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  if (!["mail", "github"].includes(s.kind)) return null;
  return (
    <Card>
      <Feedback {...supported} />
      {s.kind === "mail" && (
        <>
          <Feedback {...folders} />
          <Choices
            label={`邮箱文件夹：${s.connectorId}`}
            value={mailbox}
            values={(folders.data?.folders ?? []).map(
              (f) => [f.path, `${f.name} (${f.path})`] as const,
            )}
            onChange={(v) => {
              setMailbox(v);
              setSearch("");
              setBeforeUid(undefined);
            }}
          />
          <Text style={styles.muted}>只搜索来源配置允许的文件夹。</Text>
        </>
      )}
      <Input label={`来源搜索：${s.connectorId}`} value={query} onChange={setQuery} />
      <Button
        disabled={!query.trim() || !available("search")}
        onPress={() => {
          setSearch(query.trim());
          setBeforeUid(undefined);
          setPage(1);
        }}
      >
        搜索来源：{s.connectorId}
      </Button>
      <Feedback {...results} />
      {(results.data?.events ?? []).map((e) => (
        <Card key={e.sourceItemId}>
          <Text style={styles.text}>{e.title}</Text>
          <Text style={styles.text}>{e.text}</Text>
          {e.attachments.map((a) => (
            <Button
              key={a.sourceRef ?? a.name}
              disabled={
                !a.sourceRef || !available("files") || busy || typeof document === "undefined"
              }
              onPress={() => read("files", { ref: a.sourceRef })}
            >
              下载附件：{a.name}
            </Button>
          ))}
        </Card>
      ))}
      {(results.data?.items ?? []).map((item) => (
        <Card key={item.id}>
          <Text style={styles.text}>{item.title}</Text>
          <Text style={styles.text}>{item.body}</Text>
          <Button disabled={!available("threads")} onPress={() => setThread(item.url)}>
            完整讨论：{item.title}
          </Button>
        </Card>
      ))}
      {results.data?.incomplete_results && (
        <Text style={styles.muted}>GitHub 搜索结果不完整，请缩小条件。</Text>
      )}
      <Row>
        <Button
          disabled={
            results.loading ||
            !!results.error ||
            (s.kind === "mail"
              ? !results.data?.hasMore || !results.data.beforeUid
              : page * 100 >= (results.data?.total_count ?? 0) || page >= 100)
          }
          onPress={() =>
            s.kind === "mail" ? setBeforeUid(results.data!.beforeUid) : setPage((v) => v + 1)
          }
        >
          下一页来源：{s.connectorId}
        </Button>
        <Button
          disabled={!search}
          onPress={() => {
            setPage(1);
            setBeforeUid(undefined);
          }}
        >
          来源首页：{s.connectorId}
        </Button>
      </Row>
      {s.kind === "github" && (
        <>
          <Input label={`GitHub API 讨论 URL：${s.connectorId}`} value={url} onChange={setUrl} />
          <Button
            disabled={!/^https?:\/\//.test(url) || !available("threads")}
            onPress={() => setThread(url)}
          >
            读取完整讨论：{s.connectorId}
          </Button>
          <Feedback {...threads} />
          {threads.data && (
            <>
              <Text style={styles.text}>{threads.data.original.title}</Text>
              <Text style={styles.text}>{threads.data.original.body}</Text>
              {(["comments", "reviews", "inlineReviews"] as const).map((kind) =>
                threads.data![kind].map((c) => (
                  <Text key={`${kind}-${c.id}`} style={styles.text}>
                    {c.body}
                  </Text>
                )),
              )}
            </>
          )}
          <Input
            label={`通知线程 ID（逗号分隔）：${s.connectorId}`}
            value={ids}
            onChange={setIds}
          />
          <Button
            disabled={
              !/^\d+(\s*,\s*\d+)*$/.test(ids) ||
              ids.split(",").length > 50 ||
              !available("settle") ||
              busy
            }
            onPress={() => read("settle", { threads: ids.split(",").map((v) => v.trim()) })}
          >
            核验通知状态：{s.connectorId}
          </Button>
          {settlement.map((v) => (
            <Text key={v} style={styles.text}>
              {v}
            </Text>
          ))}
        </>
      )}
      <Feedback error={error} busy={busy} />
    </Card>
  );
}
