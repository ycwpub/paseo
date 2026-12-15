import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import type {
  ProcessManagementAction,
  ProcessManagementResult,
} from "@getpaseo/protocol/process-management";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { Switch } from "@/components/ui/switch";
import { settingsStyles } from "@/styles/settings";
import { formatSystemDateTime } from "@/utils/system-clock";
import { processStyles as styles } from "./styles";

type LogStream = "all" | "stdout" | "stderr";
const STREAM_LABELS: Record<LogStream, string> = {
  all: "全部",
  stdout: "标准输出",
  stderr: "标准错误",
};

function StreamButton({
  value,
  selected,
  busy,
  onSelect,
}: {
  value: LogStream;
  selected: LogStream;
  busy: boolean;
  onSelect: (value: LogStream) => void;
}) {
  const select = useCallback(() => onSelect(value), [onSelect, value]);
  return (
    <Button
      testID={`process-logs-${value}`}
      size="sm"
      variant={selected === value ? "default" : "outline"}
      disabled={busy}
      onPress={select}
    >
      {STREAM_LABELS[value]}
    </Button>
  );
}

function logSince(value: string): string | undefined {
  const after = value.trim();
  if (!after) return undefined;
  if (!Number.isFinite(Date.parse(after)))
    throw new Error("请输入有效的时间，例如 2026-12-15T10:00:00+08:00");
  return new Date(after).toISOString();
}

function mergeLogPages(
  previous: ProcessManagementResult,
  next: ProcessManagementResult,
): ProcessManagementResult {
  return {
    ...next,
    logs: `${previous.logs ?? ""}${next.logs ?? ""}`.slice(-200000),
    events: [...(previous.events ?? []), ...(next.events ?? [])].slice(-1000),
  };
}

function keyedEvents(events: NonNullable<ProcessManagementResult["events"]>) {
  const occurrences = new Map<string, number>();
  return events.map((event) => {
    const identity = JSON.stringify(event);
    const occurrence = (occurrences.get(identity) ?? 0) + 1;
    occurrences.set(identity, occurrence);
    return { event, key: `${identity}-${occurrence}` };
  });
}

export function ProcessLogs({
  id,
  initial,
  busy,
  onAction,
  onClose,
}: {
  id: string;
  initial: ProcessManagementResult;
  busy: boolean;
  onAction: (action: ProcessManagementAction) => Promise<ProcessManagementResult>;
  onClose: () => void;
}) {
  const [result, setResult] = useState(initial);
  const [stream, setStream] = useState<LogStream>("all");
  const [since, setSince] = useState("");
  const [follow, setFollow] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const owner = useRef({ active: true, pending: false, revision: 0 });
  const state = useRef({ result, stream, since, busy, onAction });
  state.current = { result, stream, since, busy, onAction };
  useEffect(() => {
    const current = owner.current;
    current.active = true;
    return () => {
      current.active = false;
    };
  }, []);
  const read = useCallback(
    async (reset = false) => {
      const current = owner.current;
      const latest = state.current;
      if (!current.active || current.pending || latest.busy) return;
      const revision = current.revision;
      current.pending = true;
      try {
        const next = await latest.onAction({
          type: "logs",
          id,
          limit: 200,
          stream: latest.stream,
          since: logSince(latest.since),
          cursor: reset ? undefined : (latest.result.cursor ?? undefined),
          ...(!reset && latest.result.eventCursor
            ? { eventCursor: latest.result.eventCursor }
            : {}),
        });
        if (!current.active || revision !== current.revision) return;
        setResult(reset ? next : mergeLogPages(latest.result, next));
        setError(null);
      } catch (e) {
        if (current.active && revision === current.revision)
          setError(e instanceof Error ? e.message : String(e));
      } finally {
        current.pending = false;
      }
    },
    [id],
  );
  useEffect(() => {
    if (!follow) return;
    const timer = setInterval(() => {
      void read();
    }, 2000);
    return () => clearInterval(timer);
  }, [follow, read]);
  const select = useCallback(
    (value: LogStream) => {
      owner.current.revision++;
      setStream(value);
      setResult({ ...initial, logs: "", events: [], cursor: undefined, eventCursor: undefined });
    },
    [initial],
  );
  const changeSince = useCallback(
    (value: string) => {
      owner.current.revision++;
      setSince(value);
      setResult({ ...initial, logs: "", events: [], cursor: undefined, eventCursor: undefined });
    },
    [initial],
  );
  const refresh = useCallback(() => {
    void read(true);
  }, [read]);
  const readNext = useCallback(() => {
    void read();
  }, [read]);
  return (
    <View style={settingsStyles.card}>
      <View style={styles.card}>
        <View style={styles.row}>
          <Text style={[styles.heading, styles.grow]}>运行日志与事件</Text>
          <Button size="sm" variant="outline" disabled={busy} onPress={refresh}>
            刷新日志
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onPress={readNext}>
            读取下一页
          </Button>
          <Button size="sm" variant="ghost" onPress={onClose}>
            关闭
          </Button>
        </View>
        <View style={styles.row}>
          {(["all", "stdout", "stderr"] as const).map((value) => (
            <StreamButton
              key={value}
              value={value}
              selected={stream}
              busy={busy}
              onSelect={select}
            />
          ))}
        </View>
        <Field label="起始时间（可选，ISO 格式）">
          <FormTextInput
            testID="process-logs-since"
            value={since}
            onChangeText={changeSince}
            placeholder="2026-12-15T10:00:00+08:00"
            autoCapitalize="none"
          />
        </Field>
        <View style={styles.switchRow}>
          <Text style={[styles.text, styles.grow]}>持续读取（每 2 秒）</Text>
          <Switch
            testID="process-logs-follow"
            value={follow}
            onValueChange={setFollow}
            accessibilityLabel="持续读取日志"
          />
        </View>
        {error && (
          <Text style={styles.error} accessibilityRole="alert">
            {error}
          </Text>
        )}
        <Text style={styles.logs} selectable testID="process-log-output">
          {result.logs || "暂无运行日志"}
        </Text>
        {keyedEvents(result.events ?? []).map(({ event, key }) => (
          <Text
            style={styles.muted}
            selectable
            key={key}
          >{`${formatSystemDateTime(event.at)} · ${event.message}`}</Text>
        ))}
      </View>
    </View>
  );
}
