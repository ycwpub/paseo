import type { PaseoApi } from "@getpaseo/plugin/server";
import type { z } from "zod";
import type { taskRequestSchema } from "../../shared/companion.js";
import {
  redactionRules,
  traceOptionsSchema,
  imageOptionsSchema,
  type TraceOptions,
  type ImageOptions,
} from "../../shared/creative.js";
import { imageBlocks } from "./markdown.js";
import { recordedImages } from "./attachments.js";
import { block, eventMarkdown, traceSummary } from "./trace-presentation.js";

type Rule = (typeof redactionRules)[number];
const MARK = "[已脱敏]";
const normalize = (key: string) =>
  key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[.\s-]+/g, "_")
    .toLowerCase();
const benign =
  /^(?:(?:input|output|prompt|completion|thought|thinking|reasoning|cache_read|cache_write|cached|total|max|min|context|window|used|remaining)_tokens?|tokens?|token_(?:count|usage|limit|budget|rate|speed|id|type|index|length|size|expires_at|ttl)|tokenizer)$|_(?:enabled|disabled|configured|count|length|size|ms|type|name|mode|status|id|ids)$/;
const headerKey =
  /(?:^|_)(?:authorization|proxy_authorization|cookie|cookies|set_cookie|x_api_key|x_auth_token|x_access_token|x_signature)$/;
const fieldKey =
  /(?:^|_)(?:secret|secrets|password|passwd|pwd|passphrase|credential|credentials|private_key|api_key|apikey|access_key|secret_access_key|encrypt_key|encryption_key|signing_key|auth_key|token|bearer|access_token|refresh_token|id_token|verification_token|csrf_token|xsrf_token|signature)$/;

export function redactValue<T>(
  input: T,
  options: { rules?: readonly Rule[]; secrets?: readonly string[] } = {},
): { value: T; count: number; countsByRule: Record<string, number> } {
  const enabled = new Set(options.rules ?? redactionRules),
    countsByRule: Record<string, number> = {};
  const bump = (rule: Rule) => {
    countsByRule[rule] = (countsByRule[rule] ?? 0) + 1;
  };
  const replace = (
    value: string,
    pattern: RegExp,
    rule: Rule,
    render: (...args: string[]) => string = () => MARK,
  ) =>
    value.replace(pattern, (...args) => {
      if (String(args[0]).includes(MARK)) return args[0];
      bump(rule);
      return render(...args);
    });
  const text = (value: string, depth = 0): string => {
    if (enabled.size && /^\s*[[{]/.test(value)) {
      try {
        const parsed: unknown = JSON.parse(value);
        return JSON.stringify(visit(parsed, depth + 1));
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
    }
    let next = value;
    if (enabled.has("tokens")) {
      for (const secret of [...new Set(options.secrets ?? [])]
        .filter(Boolean)
        .sort((a, b) => b.length - a.length)) {
        const parts = next.split(secret);
        if (parts.length > 1) {
          countsByRule.tokens = (countsByRule.tokens ?? 0) + parts.length - 1;
          next = parts.join(MARK);
        }
      }
      for (const regex of [
        /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
        /\b(?:Bearer|Basic)\s+[^\s"'`,;\])}>]+/gi,
        /\b(?:sk-(?:proj-|ant-)?|xai-|gh[pousr]_|github_pat_|glpat-|xox[baprs]-|npm_|pypi-|cli_secret)[A-Za-z0-9_-]{8,}/g,
        /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
        /\bAIza[A-Za-z0-9_-]{30,}/g,
        /\b(?:t|u)-[A-Za-z0-9_-]{16,}/g,
        /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]{8,})?/g,
        /\bv1\.[A-Za-z0-9_-]{12,}(?:\.[A-Za-z0-9_-]{6,})*/g,
      ])
        next = replace(next, regex, "tokens");
    }
    if (enabled.has("headers")) {
      next = replace(
        next,
        /\b(Authorization|Proxy-Authorization|X-API-Key|X-Auth-Token|X-Signature|Cookie|Set-Cookie)\s*:\s*([^\r\n"']+)/gi,
        "headers",
        (_, key) => `${key}: ${MARK}`,
      );
      next = replace(
        next,
        /(\s(?:--cookie|-b|--user|-u)(?:\s+|=))(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s]+)/g,
        "headers",
        (_, prefix) => `${prefix}${MARK}`,
      );
    }
    if (enabled.has("urls")) {
      next = replace(
        next,
        /\b([a-z][a-z\d+.-]*:\/\/)[^/\s@"'<>]+@/gi,
        "urls",
        (_, prefix) => `${prefix}${MARK}@`,
      );
      next = replace(
        next,
        /([?&#;]|&amp;)(t|token|access_token|refresh_token|id_token|auth_token|api[_-]?key|secret|password|sig|signature|auth|credential|x-amz-signature|x-amz-security-token|x-amz-credential|x-goog-signature|x-goog-credential)=([^&#\s"'<>)\]}]+)/gi,
        "urls",
        (_, sep, key) => `${sep}${key}=${MARK}`,
      );
    }
    if (enabled.has("fields")) {
      next = next.replace(
        /(["']?)([A-Za-z_][\w.-]{1,63})\1\s*([=:])\s*(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^\s,;\]}<>]+))/g,
        (all, quote, key, sep, double, single, bare) => {
          const normalized = normalize(key);
          if (
            benign.test(normalized) ||
            !fieldKey.test(normalized) ||
            headerKey.test(normalized) ||
            [double, single, bare].some((candidate) => candidate === MARK)
          )
            return all;
          bump("fields");
          return `${quote}${key}${quote}${sep} "${MARK}"`;
        },
      );
    }
    return next;
  };
  const visit = (value: unknown, depth = 0): unknown => {
    if (depth > 100) throw new Error("TRACE_DEPTH_LIMIT");
    if (typeof value === "string") return text(value, depth);
    if (Array.isArray(value)) return value.map((item) => visit(item, depth + 1));
    if (value && typeof value === "object")
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => {
          const normalized = normalize(key);
          let rule: Rule | undefined;
          if (!benign.test(normalized)) {
            if (headerKey.test(normalized)) rule = "headers";
            else if (fieldKey.test(normalized)) rule = "fields";
          }
          if (rule && enabled.has(rule) && item !== null && item !== "" && item !== MARK) {
            bump(rule);
            return [text(key, depth), MARK];
          }
          return [text(key, depth), visit(item, depth + 1)];
        }),
      );
    return value;
  };
  const value = visit(input) as T;
  return { value, count: Object.values(countsByRule).reduce((a, b) => a + b, 0), countsByRule };
}

export interface TraceEvent {
  seq: number;
  seqEnd?: number;
  turnId?: string;
  timestamp?: string;
  item: Record<string, unknown>;
  turnMetrics?: unknown;
}
export interface TraceSource {
  snapshot(): Promise<{
    agent: unknown;
    upperBound: number;
    epoch: string;
    requests?: z.infer<typeof taskRequestSchema>[];
  }>;
  page(after: number, limit: number): Promise<TraceEvent[]>;
}
export function nativeTraceSource(
  paseo: PaseoApi,
  agentId: string,
  taskRequests?: () => Promise<z.infer<typeof taskRequestSchema>[]>,
): TraceSource {
  const ref = paseo.agents.ref(agentId);
  let epoch: string | undefined,
    upperBound = 0;
  return {
    async snapshot() {
      const page = await ref.timeline.refetch({
        direction: "tail",
        limit: 1,
        projection: "canonical",
      });
      if (page.error || page.gap || page.staleCursor) throw new Error("TRACE_SNAPSHOT_FAILED");
      epoch = page.epoch;
      upperBound = page.window.maxSeq;
      return {
        agent: page.agent ?? ref.current(),
        upperBound,
        epoch,
        requests: await taskRequests?.(),
      };
    },
    async page(after, limit) {
      if (!epoch) throw new Error("TRACE_SNAPSHOT_REQUIRED");
      const page = await ref.timeline.refetch({
        direction: "after",
        cursor: { epoch, seq: after },
        limit,
        projection: "canonical",
      });
      if (page.error || page.epoch !== epoch || page.reset || page.staleCursor || page.gap)
        throw new Error("TRACE_SNAPSHOT_CHANGED");
      if (page.retirements?.some((retirement) => retirement.seq > upperBound))
        throw new Error("TRACE_REWOUND_DURING_EXPORT");
      // Historical rewinds are real timeline operations, not export failures or invented messages.
      return [
        ...(page.retirements ?? []).map((retirement) => ({
          seq: retirement.seq,
          item: { type: "timeline_rewind", retireFromSeq: retirement.retireFromSeq },
        })),
        ...page.entries.map((entry) => ({
          seq: entry.seqStart,
          seqEnd: entry.seqEnd,
          turnId: entry.turnId,
          timestamp: entry.timestamp,
          item: entry.item as unknown as Record<string, unknown>,
          turnMetrics: entry.turnMetrics,
        })),
      ];
    },
  };
}
export async function captureTrace(
  source: TraceSource,
  pageSize: number,
): Promise<{
  agent: unknown;
  upperBound: number;
  epoch: string;
  events: TraceEvent[];
  requests?: z.infer<typeof taskRequestSchema>[];
}> {
  const snapshot = await source.snapshot();
  const events: TraceEvent[] = [];
  let after = 0,
    bytes = 0;
  while (after < snapshot.upperBound) {
    const page = await source.page(after, pageSize);
    if (!page.length) throw new Error("TRACE_PAGE_GAP");
    const sorted = [...page].sort((a, b) => a.seq - b.seq);
    for (const event of sorted) {
      if (event.seq <= after) throw new Error("TRACE_PAGE_NOT_ADVANCING");
      if (event.seq > snapshot.upperBound) break;
      if ((event.seqEnd ?? event.seq) > snapshot.upperBound)
        throw new Error("TRACE_SNAPSHOT_CHANGED");
      if ((bytes += JSON.stringify(event).length) > 24 * 1024 * 1024 || events.length >= 100000)
        throw new Error("TRACE_EXPORT_LIMIT");
      retireEvents(events, event);
      events.push(event);
      after = event.seqEnd ?? event.seq;
    }
    if (after >= snapshot.upperBound) break;
    if (sorted.every((event) => event.seq > snapshot.upperBound)) throw new Error("TRACE_PAGE_GAP");
  }
  return { ...snapshot, events };
}
function retireEvents(events: TraceEvent[], event: TraceEvent) {
  if (event.item.type !== "timeline_rewind" || typeof event.item.retireFromSeq !== "number") return;
  for (let index = events.length - 1; index >= 0; index--)
    if (events[index]!.seq >= event.item.retireFromSeq && events[index]!.seq < event.seq)
      events.splice(index, 1);
}
export async function exportTrace(source: TraceSource, input: TraceOptions, secrets: string[]) {
  const options = traceOptionsSchema.parse(input);
  const bi = (zh: string, en: string) => (options.lang === "en" ? en : zh);
  if (options.raw && !options.confirmRaw) throw new Error("TRACE_RAW_CONFIRM_REQUIRED");
  const snapshot = await captureTrace(source, options.pageSize);
  const events = options.turnId
    ? snapshot.events.filter((event) => (event.turnId ?? event.item.turnId) === options.turnId)
    : snapshot.events;
  if (options.turnId && !events.length) throw new Error("TRACE_TURN_NOT_FOUND");
  const matchedRequests = (snapshot.requests ?? []).flatMap((request) => {
    const event = events.find(
      (candidate) =>
        candidate.item.type === "user_message" &&
        candidate.item.messageId === request.messageId &&
        candidate.item.text === request.sentPrompt,
    );
    return event && request.acceptedAt ? [{ ...request, turnId: event.turnId }] : [];
  });
  const gaps = [
    bi(
      "原始 provider 协议报文不由公共 timeline SDK 提供；仅保留 canonical item 中实际存在的 raw 字段。",
      "The public timeline SDK does not expose provider wire messages; only actual canonical raw fields are retained.",
    ),
  ];
  if (
    events.some(
      (event) =>
        event.item.type === "user_message" &&
        !matchedRequests.some((request) => request.messageId === event.item.messageId) &&
        !["originalText", "originalPrompt", "original", "sentPrompt"].some(
          (key) => event.item[key] !== undefined,
        ),
    )
  )
    gaps.push(
      bi(
        "公共 timeline 只提供实际用户消息，缺失的原始提示词未伪造或复制。",
        "The public timeline provides actual user messages; missing original prompts are not invented or duplicated.",
      ),
    );
  if (!events.some((event) => event.turnMetrics || event.item.tokens || event.item.usage))
    gaps.push(
      bi(
        "所选记录无 token/turnMetrics，未估算或伪造 token 数。",
        "Selected records have no token/turnMetrics data; token counts are not estimated or invented.",
      ),
    );
  const payload = {
    format: "paseo.creative.trace",
    schemaVersion: 1,
    metadata: {
      agentId: options.agentId,
      scope: options.turnId ? "turn" : "session",
      lang: options.lang,
      turnId: options.turnId,
      exportedAt: new Date().toISOString(),
      snapshotMaxSequence: snapshot.upperBound,
      epoch: snapshot.epoch,
      raw: options.raw,
      redactionRules: options.raw ? [] : options.rules,
    },
    agent: snapshot.agent,
    events,
    requests: matchedRequests,
    summary: traceSummary(events),
    gaps,
  };
  const redacted = redactValue(payload, { rules: options.raw ? [] : options.rules, secrets });
  let warning = bi(
    "自定义脱敏规则可能遗漏敏感信息，请在分享前复核。",
    "Custom redaction rules may miss sensitive information. Review before sharing.",
  );
  if (options.raw)
    warning = bi(
      "原始模式可能包含敏感信息，请勿公开分享。",
      "Raw mode may contain sensitive information. Do not share publicly.",
    );
  else if (options.rules.length === 4)
    warning = bi(
      "已按默认严格策略脱敏，请在分享前复核。",
      "Strictly redacted using the default policy. Review before sharing.",
    );
  const final = {
    ...redacted.value,
    redactionCount: redacted.count,
    countsByRule: redacted.countsByRule,
    warning,
  };
  const content =
    options.format === "json"
      ? JSON.stringify(final, null, 2)
      : [
          bi("# 会话轨迹", "# Session Trace"),
          warning,
          `${bi("快照上界", "Snapshot Upper Bound")}: ${snapshot.upperBound}; ${bi("脱敏", "Redactions")}: ${redacted.count}`,
          bi("## 会话", "## Session"),
          block(final.agent),
          bi("## 汇总", "## Summary"),
          block(final.summary),
          bi("## 原始任务与实际请求", "## Original Tasks and Accepted Requests"),
          ...final.requests.map((request) => block(request)),
          bi("## 记录", "## Events"),
          ...final.events.flatMap((event) => eventMarkdown(event, options.lang)),
          bi("## 数据缺口", "## Data Gaps"),
          ...gaps,
        ].join("\n\n");
  return {
    content,
    filename: `trace-${options.agentId.replace(/[^\w-]/g, "_").slice(0, 80)}${options.turnId ? "-turn" : ""}.${options.format}`,
    contentType: options.format === "json" ? "application/json" : "text/markdown",
    snapshotMaxSequence: snapshot.upperBound,
    redactionCount: redacted.count,
    countsByRule: redacted.countsByRule,
    warning,
    gaps,
  };
}

export function maskImageText(text: string, options: ImageOptions): string {
  let result = text;
  if (options.maskPaths !== false)
    result = result.replace(
      /(?:file:\/\/\/|\/(?:Users|home|private|tmp|etc|var|opt|root|workspace)\/|[A-Za-z]:[\\/]|\\\\)[^\s"'<>`]+/g,
      "[路径已遮盖]",
    );
  if (options.maskIps !== false) {
    result = result.replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[IP已遮盖]");
    result = result.replace(
      /(?:\[[0-9a-f:]+\]|\b[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){2,7})\b/gi,
      "[IP已遮盖]",
    );
  }
  return result;
}
export function imageEntries(events: TraceEvent[], input: ImageOptions) {
  const options = imageOptionsSchema.parse(input),
    ids = new Set(options.selectedIds),
    masked = new Set(options.maskedIds);
  const turn = (event: TraceEvent) =>
    event.turnId ?? (typeof event.item.turnId === "string" ? event.item.turnId : undefined);
  const message = (event: TraceEvent) =>
    ["user_message", "assistant_message"].includes(String(event.item.type));
  const selectedTurns = new Set(
    events
      .filter((event) => ids.has(String(event.seq)))
      .map(turn)
      .filter(Boolean),
  );
  const latest = events.toReversed().find(message);
  const anchor =
    options.turnId ?? (options.scope !== "multiple" && latest ? turn(latest) : undefined);
  const anchorStart =
    latest && !anchor && options.scope !== "multiple"
      ? (events
          .toReversed()
          .find((event) => event.seq <= latest.seq && event.item.type === "user_message")?.seq ??
        latest.seq)
      : undefined;
  let selected = events.filter((event) => {
    if (ids.size)
      return (
        ids.has(String(event.seq)) ||
        (options.includeActivities && !message(event) && selectedTurns.has(turn(event)))
      );
    if (anchor) return turn(event) === anchor;
    return anchorStart === undefined || event.seq >= anchorStart;
  });
  if (options.scope === "reply_only")
    selected = selected.filter((event) => event.item.type !== "user_message");
  if (options.detail === "messages_only") selected = selected.filter(message);
  return selected.map((event) => {
    const kind = String(event.item.type ?? "event");
    let text = JSON.stringify(event.item, null, 2);
    if (typeof event.item.text === "string") text = event.item.text;
    else if (options.detail === "compact")
      text = `${event.item.name ?? kind} · ${event.item.status ?? ""}`;
    const id = String(event.seq);
    const attachmentBlocks = recordedImages(event.item, text).map(({ src, name }, index) => {
      const key = `${id}:attachment${index}`,
        hidden = masked.has(id) || options.maskedBlockKeys.includes(key);
      return {
        key,
        type: "attachment",
        markdown: hidden
          ? "[已遮盖]"
          : `![${name.replace(/[[\]\r\n]/g, "_")}](${src.replace(/[()\s]/g, (char) => encodeURIComponent(char))})`,
        masked: hidden,
      };
    });
    // Compute stable keys before path/IP replacement changes Markdown parsing.
    const blocks = [
      ...imageBlocks(id, masked.has(id) ? "[已遮盖]" : text, options.maskedBlockKeys),
      ...attachmentBlocks,
    ];
    for (const entry of blocks) entry.markdown = maskImageText(entry.markdown, options);
    return {
      id: String(event.seq),
      turnId: turn(event),
      kind,
      text: blocks.map((entry) => entry.markdown).join("\n\n"),
      timestamp:
        event.timestamp ??
        (typeof event.item.timestamp === "string" ? event.item.timestamp : undefined),
      blocks,
    };
  });
}

export async function listTraceSessions(paseo: PaseoApi, cursor?: string) {
  const page = await paseo.agents.list({
    sort: [{ key: "created_at", direction: "desc" }],
    page: { limit: 100, ...(cursor ? { cursor } : {}) },
  });
  return {
    sessions: page.entries.map(({ agent }) => ({
      agentId: agent.id,
      title: agent.title || agent.id,
    })),
    nextCursor: page.pageInfo.nextCursor ?? undefined,
  };
}
export async function listTraceTurns(paseo: PaseoApi, agentId: string) {
  const snapshot = await captureTrace(nativeTraceSource(paseo, agentId), 200);
  const turns = new Map<
    string,
    { turnId: string; prompt: string; firstSequence: number; lastSequence: number }
  >();
  for (const event of snapshot.events) {
    const turnId =
      event.turnId ?? (typeof event.item.turnId === "string" ? event.item.turnId : undefined);
    if (!turnId) continue;
    const entry = turns.get(turnId) ?? {
      turnId,
      prompt: "",
      firstSequence: event.seq,
      lastSequence: event.seq,
    };
    entry.lastSequence = event.seqEnd ?? event.seq;
    if (!entry.prompt && event.item.type === "user_message" && typeof event.item.text === "string")
      entry.prompt = event.item.text.slice(0, 200);
    turns.set(turnId, entry);
  }
  return { turns: [...turns.values()].toReversed(), snapshotMaxSequence: snapshot.upperBound };
}
