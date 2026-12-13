/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Structured forms use non-memoized controls and entity-specific actions. */
import { useMemo, useState } from "react";
import { View } from "react-native";
import type {
  ArchivePage,
  ArchiveRecordSummary,
  ArchivedRecord,
  ArchiveSource,
  ArchiveCursor,
  ArchiveEntityContribution,
  ArchiveKnowledgeContribution,
  ArchiveLearningProposal,
  ArchiveLearningAudit,
} from "@getpaseo/protocol/knowledge-archive";
import { usePersona, usePersonaAction, usePersonaQuery } from "./context";
import { CursorControls } from "./pagination";
import { downloadArtifact } from "./source-queries";
import { validateRequest, queryAvailable, errorMessage } from "./rpc";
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
// oxlint-disable-next-line complexity -- Independent query and action guards render four structured knowledge views.
export function Knowledge() {
  const [tab, setTab] = useState("records");
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [source, setSource] = useState("");
  const [after, setAfter] = useState<ArchiveCursor>();
  const [selected, setSelected] = useState<ArchiveRecordSummary>();
  const [newSource, setNewSource] = useState("");
  const [sourceCursor, setSourceCursor] = useState<ArchiveCursor>();
  const [entityCursor, setEntityCursor] = useState<ArchiveCursor>();
  const [pointCursor, setPointCursor] = useState<ArchiveCursor>();
  const [learningCursor, setLearningCursor] = useState<ArchiveCursor>();
  const records = usePersonaQuery<ArchivePage<ArchiveRecordSummary>>(
    "knowledge-archive",
    search ? "search" : "listRecords",
    {
      limit: 30,
      ...(after ? { after } : {}),
      ...(source ? { sourceId: source } : {}),
      ...(search ? { query: search, mode: "fulltext" } : {}),
    },
    tab === "records",
  );
  const sources = usePersonaQuery<ArchivePage<ArchiveSource>>("knowledge-archive", "listSources", {
    limit: 100,
    ...(sourceCursor ? { after: sourceCursor } : {}),
  });
  const entities = usePersonaQuery<ArchivePage<ArchiveEntityContribution>>(
    "knowledge-archive",
    "listEntities",
    {
      limit: 100,
      ...(query ? { alias: query } : {}),
      ...(entityCursor ? { after: entityCursor } : {}),
    },
    tab === "entities",
  );
  const points = usePersonaQuery<ArchivePage<ArchiveKnowledgeContribution>>(
    "knowledge-archive",
    "listKnowledge",
    { limit: 100, ...(pointCursor ? { after: pointCursor } : {}) },
    tab === "entities",
  );
  const learning = usePersonaQuery<ArchivePage<ArchiveLearningProposal>>(
    "knowledge-archive",
    "listLearning",
    { limit: 100, ...(learningCursor ? { after: learningCursor } : {}) },
    tab === "learning",
  );
  const action = usePersonaAction("knowledge-archive");
  return (
    <>
      <Panel title="知识归档">
        <Choices
          label="知识视图"
          value={tab}
          onChange={(v) => {
            setTab(v);
            setSelected(undefined);
          }}
          values={[
            ["records", "归档与检索"],
            ["entities", "实体与知识点"],
            ["sources", "归档来源"],
            ["learning", "学习提议"],
            ["map", "知识地图"],
          ]}
        />
        <Feedback {...action} />
        {tab === "records" && (
          <>
            <Input label="知识搜索" value={query} onChange={setQuery} />
            <Button
              onPress={() => {
                setSearch(query.trim());
                setAfter(undefined);
                setSelected(undefined);
              }}
            >
              搜索归档
            </Button>
            <Choices
              label="归档来源筛选"
              value={source}
              values={[
                ["", "全部来源"],
                ...(sources.data?.items ?? []).map((s) => [s.id, s.id] as const),
              ]}
              onChange={(v) => {
                setSource(v);
                setAfter(undefined);
                setSelected(undefined);
              }}
            />
            <Feedback {...records} />
            <Empty count={records.data?.items.length ?? 0} />
            {(records.data?.items ?? []).map((r) => (
              <Card key={`${r.sourceId}-${r.id}`}>
                <Text style={styles.text}>{r.title}</Text>
                <Text style={styles.muted}>
                  {r.category} · {r.sourceId} · 修订 {r.revision}
                </Text>
                <Text style={styles.text}>{r.summary}</Text>
                <Button onPress={() => setSelected(r)}>阅读全文：{r.title}</Button>
              </Card>
            ))}
            <Row>
              <Button
                disabled={!records.data?.next}
                onPress={() => {
                  setAfter(records.data!.next!);
                  setSelected(undefined);
                }}
              >
                下一页归档
              </Button>
              <Button disabled={!after} onPress={() => setAfter(undefined)}>
                归档首页
              </Button>
            </Row>
            <Text style={styles.muted}>检索在主机执行；分页不代表整个归档已经扫描完毕。</Text>
          </>
        )}
        {tab === "entities" && (
          <>
            <Input
              label="实体别名筛选"
              value={query}
              onChange={(v) => {
                setQuery(v);
                setEntityCursor(undefined);
              }}
            />
            <Feedback {...entities} />
            {(entities.data?.items ?? []).map((e) => (
              <Card key={`${e.sourceId}-${e.entryId}-${e.kind}-${e.name}`}>
                <Text style={styles.text}>
                  {e.name} · {e.kind}
                </Text>
                <Text style={styles.muted}>
                  别名 {e.aliases.join("、")} · 来源 {e.sourceId}/{e.entryId}
                </Text>
              </Card>
            ))}
            <Feedback {...points} />
            <CursorControls
              label="知识点"
              cursor={pointCursor}
              next={points.data?.next}
              {...points}
              setCursor={setPointCursor}
            />
            <CursorControls
              label="实体"
              cursor={entityCursor}
              next={entities.data?.next}
              {...entities}
              setCursor={setEntityCursor}
            />
            {(points.data?.items ?? []).map((p) => (
              <Card key={`${p.sourceId}-${p.entryId}-${p.topicId}-${p.kind}-${p.text}`}>
                <Text style={styles.text}>
                  {p.kind}：{p.text}
                </Text>
                <Text style={styles.muted}>
                  主题 {p.topicId} · 原记录 {p.sourceId}/{p.entryId}
                </Text>
              </Card>
            ))}
          </>
        )}
        {tab === "sources" && (
          <>
            <Input label="归档来源 ID" value={newSource} onChange={setNewSource} />
            <Button
              disabled={!newSource.trim() || !action.available("registerSource")}
              onPress={() =>
                action.act("registerSource", { id: newSource, enabled: true }, () =>
                  setNewSource(""),
                )
              }
            >
              注册归档来源
            </Button>
            <Feedback {...sources} />
            <CursorControls
              label="来源"
              cursor={sourceCursor}
              next={sources.data?.next}
              {...sources}
              setCursor={setSourceCursor}
            />
            {(sources.data?.items ?? []).map((s) => (
              <Card key={s.id}>
                <Text style={styles.text}>
                  {s.id} · {s.enabled ? "已启用" : "停用"} · {s.forgotten ? "已遗忘" : "保留"}
                </Text>
                <Row>
                  <Button
                    disabled={s.forgotten || !action.available("setSourceEnabled")}
                    onPress={() =>
                      action.act("setSourceEnabled", {
                        sourceId: s.id,
                        expectedRevision: s.revision,
                        enabled: !s.enabled,
                      })
                    }
                  >
                    {s.enabled ? "停用归档" : "启用归档"}
                  </Button>
                  <Button
                    disabled={s.forgotten || !action.available("forgetSource")}
                    onPress={() =>
                      confirmRemove("遗忘此来源及相关学习", () =>
                        action.act("forgetSource", { sourceId: s.id }),
                      )
                    }
                  >
                    遗忘来源
                  </Button>
                </Row>
              </Card>
            ))}
          </>
        )}
        {tab === "learning" && (
          <>
            <Feedback {...learning} />
            <CursorControls
              label="学习"
              cursor={learningCursor}
              next={learning.data?.next}
              {...learning}
              setCursor={setLearningCursor}
            />
            {(learning.data?.items ?? []).map((p) => (
              <Learning key={p.id} proposal={p} />
            ))}
            <Empty count={learning.data?.items.length ?? 0} />
          </>
        )}
        {tab === "map" && <KnowledgeMap />}
      </Panel>
      {selected && <RecordDetail key={`${selected.sourceId}-${selected.id}`} summary={selected} />}
    </>
  );
}
function RecordDetail({ summary }: { summary: ArchiveRecordSummary }) {
  const { client, capabilities } = usePersona();
  const [downloadError, setDownloadError] = useState("");
  const [downloading, setDownloading] = useState(false);
  const record = usePersonaQuery<ArchivedRecord>("knowledge-archive", "readRecord", {
    sourceId: summary.sourceId,
    entryId: summary.id,
  });
  const action = usePersonaAction("knowledge-archive");
  const [title, setTitle] = useState(summary.title);
  const [body, setBody] = useState<string | null>(null);
  const [reviewId, setReviewId] = useState("");
  const [memory, setMemory] = useState("");
  const [locked, setLocked] = useState("yes");
  return (
    <Panel title="知识详情">
      <Feedback {...record} />
      {record.data && (
        <>
          <Text style={styles.text}>{record.data.body}</Text>
          <Input label="归档标题" value={title} onChange={setTitle} />
          <Input label="修订正文" value={body ?? record.data.body} onChange={setBody} multiline />
          <Choices
            label="人工修订保护"
            value={locked}
            values={[
              ["yes", "锁定"],
              ["no", "允许后续更新"],
            ]}
            onChange={setLocked}
          />
          <Button
            disabled={!title.trim() || !action.available("correctRecord")}
            onPress={() => {
              const r = record.data!;
              void action.act("correctRecord", {
                sourceId: r.sourceId,
                entryId: r.id,
                expectedRevision: r.revision,
                entry: {
                  id: r.id,
                  version: r.version,
                  title,
                  category: r.category,
                  summary: r.summary,
                  body: body ?? r.body,
                  entities: r.entities,
                  points: r.points,
                },
                locked: locked === "yes",
              });
            }}
          >
            保存人工修订
          </Button>
          {record.data.attachments.map((a) => (
            <Card key={a.name}>
              <Text style={styles.muted}>
                附件 {a.name} · {a.size} 字节 · SHA256 {a.hash}
              </Text>
              <Button
                disabled={
                  downloading ||
                  typeof document === "undefined" ||
                  !queryAvailable("knowledge-archive", "readAttachment", capabilities)
                }
                onPress={async () => {
                  setDownloading(true);
                  setDownloadError("");
                  try {
                    const result = await client.personaQuery(
                      "knowledge-archive",
                      "readAttachment",
                      validateRequest("knowledge-archive", "query", "readAttachment", {
                        sourceId: summary.sourceId,
                        entryId: summary.id,
                        name: a.name,
                      }),
                    );
                    await downloadArtifact({
                      name: a.name,
                      mediaType: "application/octet-stream",
                      size: a.size,
                      digest: a.hash,
                      contentBase64: (result as { base64: string }).base64,
                    });
                  } catch (e) {
                    setDownloadError(errorMessage(e));
                  } finally {
                    setDownloading(false);
                  }
                }}
              >
                下载归档附件：{a.name}
              </Button>
            </Card>
          ))}
          <Input label="学习依据的原验收 ID" value={reviewId} onChange={setReviewId} />
          <Input label="建议学习内容" value={memory} onChange={setMemory} multiline />
          <Button
            disabled={!reviewId.trim() || !memory.trim() || !action.available("proposeLearning")}
            onPress={() =>
              action.act("proposeLearning", {
                sourceId: record.data!.sourceId,
                entryId: record.data!.id,
                expectedRevision: record.data!.revision,
                reviewId,
                memory: {
                  title,
                  category: "fact",
                  content: memory,
                  keywords: [],
                },
              })
            }
          >
            提交学习提议
          </Button>
          <Text style={styles.muted}>提议必须关联原验收，不自动写入记忆。</Text>
        </>
      )}
      <Feedback {...action} />
      <Feedback error={downloadError} busy={downloading} />
    </Panel>
  );
}
function Learning({ proposal }: { proposal: ArchiveLearningProposal }) {
  const [reason, setReason] = useState("");
  const action = usePersonaAction("knowledge-archive");
  const audit = usePersonaQuery<ArchiveLearningAudit[]>("knowledge-archive", "learningAudit", {
    proposalId: proposal.id,
  });
  return (
    <Card>
      <Text style={styles.text}>
        {proposal.memory?.title ?? "内容已清除"} · {proposal.status}
      </Text>
      <Text style={styles.text}>{proposal.memory?.content}</Text>
      <Text style={styles.muted}>
        原验收 {proposal.reviewId} · 记录 {proposal.sourceId}/{proposal.entryId}
      </Text>
      <Input label={`学习决定原因：${proposal.id}`} value={reason} onChange={setReason} />
      <Row>
        {(
          [
            ["accept", "接受学习"],
            ["reject", "拒绝学习"],
            ["revoke", "撤销学习"],
          ] as const
        ).map(([decision, label]) => (
          <Button
            key={decision}
            disabled={
              !reason.trim() ||
              (decision === "revoke"
                ? proposal.status !== "accepted"
                : proposal.status !== "pending") ||
              !action.available("decideLearning")
            }
            onPress={() =>
              action.act("decideLearning", {
                proposalId: proposal.id,
                expectedRevision: proposal.revision,
                decision,
                reason,
              })
            }
          >
            {label}
          </Button>
        ))}
      </Row>
      <Feedback {...action} />
      <Feedback {...audit} />
      {(audit.data ?? []).map((a) => (
        <Text key={a.sequence} style={styles.muted}>
          {a.timestamp} · {a.action}
        </Text>
      ))}
    </Card>
  );
}
const POINT_KIND_LABELS: Record<ArchiveKnowledgeContribution["kind"], string> = {
  concept: "概念",
  decision: "决策",
  practice: "实践",
  pitfall: "陷阱",
  fact: "事实",
  question: "问题",
};
const indentStyle = { paddingLeft: 12, gap: 4 } as const;
const pointIndentStyle = { paddingLeft: 24 } as const;
const kindPillStyle = { padding: 4 } as const;
const relationRowStyle = { flexDirection: "row", gap: 8 } as const;
interface TopicNode {
  id: string;
  name: string;
  aliases: string[];
  points: ArchiveKnowledgeContribution[];
}
/** Original KnowledgeMap's topic → subtopic → point outline, projected onto archive contributions. */
function KnowledgeMap() {
  const [mode, setMode] = useState<"outline" | "relations">("outline");
  const entities = usePersonaQuery<ArchivePage<ArchiveEntityContribution>>(
    "knowledge-archive",
    "listEntities",
    { kind: "topic", limit: 100 },
  );
  const points = usePersonaQuery<ArchivePage<ArchiveKnowledgeContribution>>(
    "knowledge-archive",
    "listKnowledge",
    { limit: 100 },
  );
  const topics = useMemo(() => {
    const names = new Map<string, { name: string; aliases: string[] }>();
    for (const entity of entities.data?.items ?? []) names.set(entity.id, entity);
    const grouped = new Map<string, ArchiveKnowledgeContribution[]>();
    for (const point of points.data?.items ?? []) {
      const list = grouped.get(point.topicId) ?? [];
      list.push(point);
      grouped.set(point.topicId, list);
    }
    return [...grouped.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, list]) => {
        const entity = names.get(id);
        return {
          id,
          name: entity?.name ?? id,
          aliases: entity?.aliases ?? [],
          points: list.sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id)),
        } satisfies TopicNode;
      });
  }, [entities.data, points.data]);
  return (
    <>
      <Choices<"outline" | "relations">
        label="知识地图视图"
        value={mode}
        onChange={setMode}
        values={
          [
            ["outline", "主题/子主题大纲"],
            ["relations", "关系可视化"],
          ] as const
        }
      />
      <Feedback {...entities} />
      <Feedback {...points} />
      <Text style={styles.muted}>
        主题 {topics.length} · 知识点 {points.data?.items.length ?? 0}
      </Text>
      <Empty count={topics.length} />
      {topics.map((topic) =>
        mode === "outline" ? (
          <TopicOutline key={topic.id} topic={topic} />
        ) : (
          <TopicRelations key={topic.id} topic={topic} />
        ),
      )}
    </>
  );
}
function TopicOutline({ topic }: { topic: TopicNode }) {
  const kinds = [...new Set(topic.points.map((p) => p.kind))];
  return (
    <Card>
      <Text style={styles.text}>
        {topic.name}
        {topic.aliases.length ? `（${topic.aliases.join("、")}）` : ""}
      </Text>
      {kinds.map((kind) => (
        <View key={kind} style={indentStyle}>
          <Text style={styles.muted}>{POINT_KIND_LABELS[kind]}</Text>
          {topic.points
            .filter((p) => p.kind === kind)
            .map((p) => (
              <View key={`${p.id}:${p.text}`} style={pointIndentStyle}>
                <Text style={styles.muted}>{p.text}</Text>
                <Text style={styles.muted}>
                  来源 {p.sourceId}/{p.entryId}
                </Text>
              </View>
            ))}
        </View>
      ))}
    </Card>
  );
}
function TopicRelations({ topic }: { topic: TopicNode }) {
  const byKind = new Map<string, number>();
  for (const point of topic.points) byKind.set(point.kind, (byKind.get(point.kind) ?? 0) + 1);
  return (
    <Card>
      <Text style={styles.text}>{topic.name}</Text>
      <Row>
        {[...byKind.entries()].map(([kind, count]) => (
          <View key={kind} style={kindPillStyle}>
            <Text style={styles.muted}>
              {POINT_KIND_LABELS[kind as ArchiveKnowledgeContribution["kind"]]} {count}
            </Text>
          </View>
        ))}
      </Row>
      {topic.points.map((p) => (
        <View key={`${p.id}:${p.text}`} style={relationRowStyle}>
          <Text style={styles.muted}>{POINT_KIND_LABELS[p.kind]}</Text>
          <Text style={styles.text}>{p.text}</Text>
        </View>
      ))}
    </Card>
  );
}
