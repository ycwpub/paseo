import { createHmac, timingSafeEqual } from "node:crypto";
import { sourceEnvelope, type Envelope, type Source } from "../../shared/router.js";

export class IngressError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly statusCode: number,
  ) {
    super(`${code}: ${message}`);
  }
}
const fail = (code: string, message: string, status: number): never => {
  throw new IngressError(code, message, status);
};
export type IngressHeaders = Record<string, string | string[] | undefined>;
export function header(headers: IngressHeaders, name: string) {
  const value = Object.entries(headers).find(
    ([key]) => key.toLowerCase() === name.toLowerCase(),
  )?.[1];
  return Array.isArray(value) ? value[0] : value;
}
export function signatureFor(body: string, secret: string) {
  return `sha256=${createHmac("sha256", secret).update(body, "utf8").digest("hex")}`;
}
export function safeEqual(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const str = (value: unknown) => (typeof value === "string" ? value : undefined);
export function correlationFor(
  config: Source["config"]["correlation"],
  envelope: Envelope,
): { key?: string; reason?: string } {
  if (config.mode === "per_event") return { key: `${envelope.sourceId}:event:${envelope.eventId}` };
  if (envelope.correlationKey?.trim()) return { key: envelope.correlationKey.trim() };
  if (config.mode === "object") return { key: `${envelope.object.type}:${envelope.object.id}` };
  const context = {
    object: envelope.object,
    payload: envelope.payload,
    actor: envelope.actor ?? {},
    eventType: envelope.eventType,
    sourceId: envelope.sourceId,
  };
  let missing = false;
  const key = (config.template ?? "").replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_match, path: string) => {
    const value = path
      .split(".")
      .reduce<unknown>(
        (current, part) =>
          Object.hasOwn(record(current), part) ? record(current)[part] : undefined,
        context,
      );
    if (value === undefined || value === null || value === "") {
      missing = true;
      return "";
    }
    return String(value);
  });
  return missing || !key.trim() ? { reason: "关联模板缺少变量或结果为空" } : { key };
}
function githubEventType(event: string | undefined, action: string | undefined): string {
  if (event === "issues") return `issue.${action === "opened" ? "created" : (action ?? "event")}`;
  const prefix = { issue_comment: "issue_comment", pull_request: "pr", check_run: "ci" }[
    event ?? ""
  ];
  return `${prefix ?? `github.${event ?? "unknown"}`}.${action ?? "event"}`;
}
function githubObjectType(event: string | undefined, pullRequest: unknown): string {
  if (event === "pull_request" || pullRequest) return "pr";
  return event === "check_run" ? "ci" : "issue";
}
function githubObjectDetails(
  issue: Record<string, unknown>,
  pr: Record<string, unknown>,
  check: Record<string, unknown>,
  comment: Record<string, unknown>,
  eventType: string,
) {
  return {
    title: str(issue.title) ?? str(pr.title) ?? str(check.name) ?? eventType,
    url: str(issue.html_url) ?? str(pr.html_url) ?? str(comment.html_url) ?? str(check.html_url),
  };
}
export function normalizeGithubWebhook(
  body: string,
  headers: IngressHeaders,
  sourceId: string,
  now = new Date(),
): { envelope: Envelope; ignored: boolean; reason?: string } {
  const value = record(JSON.parse(body));
  const repo = record(value.repository);
  const issue = record(value.issue);
  const pr = record(value.pull_request);
  const check = record(value.check_run);
  const comment = record(value.comment);
  const firstPr = Array.isArray(check.pull_requests) ? record(check.pull_requests[0]) : {};
  const number = issue.number ?? pr.number ?? firstPr.number;
  const repoName = str(repo.full_name);
  const event = header(headers, "x-github-event");
  const action = str(value.action);
  const delivery =
    header(headers, "x-github-delivery") ?? fail("INVALID_EVENT", "缺少 GitHub delivery ID", 400);
  const sender = record(value.sender);
  const login = str(sender.login);
  const eventType = githubEventType(event, action);
  const objectId =
    repoName && number
      ? `${repoName}#${number}`
      : (str(issue.node_id) ?? str(pr.node_id) ?? delivery);
  return {
    envelope: sourceEnvelope.parse({
      specVersion: "agentdock.source.v1",
      sourceId,
      eventId: delivery,
      eventType,
      dedupeKey: `github:${delivery}`,
      occurredAt: now.toISOString(),
      object: {
        type: githubObjectType(event, value.pull_request),
        id: objectId,
        ...githubObjectDetails(issue, pr, check, comment, eventType),
      },
      actor: {
        id: login,
        name: login,
        isBot: sender.type === "Bot" || /\[bot\]$|bot$/i.test(login ?? ""),
      },
      correlationKey: repoName && number ? `github:${objectId}` : undefined,
      payload: value,
      traceId: `trace_${delivery}`,
    }),
    ignored: !repoName || !number || !event,
    reason: !repoName || !number || !event ? "GitHub 事件缺少仓库或对象编号" : undefined,
  };
}
export interface VerifyIngressInput {
  source: Source | undefined;
  sourceId: string;
  body: string;
  headers: IngressHeaders;
  github?: boolean;
  now?: Date;
  bodyLimitBytes?: number;
  toleranceMs?: number;
}
function verifySignature(input: VerifyIngressInput, now: Date): Source {
  if (Buffer.byteLength(input.body, "utf8") > (input.bodyLimitBytes ?? 1024 * 1024))
    fail("PAYLOAD_TOO_LARGE", "正文超过上限", 413);
  const source = input.source ?? fail("SOURCE_NOT_FOUND", "消息源不存在", 404);
  if (!source.enabled) fail("SOURCE_DISABLED", "消息源已禁用", 409);
  const secret = input.github
    ? (source.secrets.githubWebhookSecret ?? source.secrets.signingSecret)
    : (source.secrets.signingSecret ?? source.secrets.githubWebhookSecret);
  if (!secret) fail("SOURCE_SECRET_MISSING", "未配置签名密钥", 503);
  const signature = header(
    input.headers,
    input.github ? "x-hub-signature-256" : "x-agentdock-signature",
  );
  if (!signature || !safeEqual(signature, signatureFor(input.body, secret!)))
    fail("INVALID_SIGNATURE", "事件签名无效", 401);
  if (!input.github) {
    const timestamp = Number(header(input.headers, "x-agentdock-timestamp"));
    if (!Number.isFinite(timestamp)) fail("INVALID_TIMESTAMP", "时间戳无效", 401);
    if (Math.abs(now.getTime() - timestamp) > (input.toleranceMs ?? 300000))
      fail("STALE_EVENT", "时间戳超出允许范围", 401);
  }
  return source;
}
export function verifyIngress(input: VerifyIngressInput) {
  const now = input.now ?? new Date();
  const source = verifySignature(input, now);
  let normalized: { envelope: Envelope; ignored: boolean; reason?: string };
  try {
    normalized = input.github
      ? normalizeGithubWebhook(input.body, input.headers, input.sourceId, now)
      : {
          envelope: sourceEnvelope.parse(JSON.parse(input.body)),
          ignored: false,
        };
  } catch (error) {
    if (error instanceof IngressError) throw error;
    return fail("INVALID_EVENT", "事件正文不是合法规范事件", 400);
  }
  const envelope = normalized.envelope;
  if (envelope.sourceId !== input.sourceId) fail("INVALID_EVENT", "sourceId 与路径不匹配", 400);
  normalized = applySourcePolicy(source, normalized);
  const correlation = correlationFor(source.config.correlation, envelope);
  return {
    ...normalized,
    correlationKey: correlation.key,
    correlationReason: correlation.reason,
    checkpoint:
      str(envelope.payload.cursor) ?? str(envelope.payload.checkpoint) ?? envelope.eventId,
  };
}
function applySourcePolicy(
  source: Source,
  normalized: { envelope: Envelope; ignored: boolean; reason?: string },
) {
  const envelope = normalized.envelope;
  const repo =
    str(record(envelope.payload.repository).full_name) ??
    (/^[^/]+\/[^#]+#\d+$/.test(envelope.object.id) ? envelope.object.id.split("#")[0] : undefined);
  if (source.config.allowedRepos.length && (!repo || !source.config.allowedRepos.includes(repo)))
    fail("REPO_NOT_ALLOWED", "仓库不在白名单", 403);
  if (
    source.config.allowedEvents.length &&
    !source.config.allowedEvents.includes(envelope.eventType)
  )
    normalized = { ...normalized, ignored: true, reason: "事件类型不在白名单" };
  if (
    envelope.actor?.isBot &&
    /<!--\s*agentdock:/i.test(String(record(envelope.payload.comment).body ?? ""))
  )
    normalized = { ...normalized, ignored: true, reason: "忽略自身评论回声" };
  return normalized;
}
