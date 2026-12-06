import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  PERMISSION_LAYER_IDS,
  SecurityRequestHistoryRecordSchema,
  type PermissionLayerId,
  type SecurityHttpRequestContent,
  type SecurityHttpRequestType,
  type SecurityRequestHistoryKind,
  type SecurityRequestHistoryRecord,
  type SecurityRequestType,
  type SecurityRequestTypeSummary,
} from "@getpaseo/protocol/messages";
import {
  parseHttpsInspectionFailureReason,
  SecurityHttpRequestContentSchema,
} from "@getpaseo/protocol/security/request-history-rpc-schemas";
import { runAuditFileOperation } from "./audit-file-operations.js";

const DEFAULT_RETENTION_DAYS = 30;
const DEFAULT_MAX_ENTRIES = 20_000;
const DEFAULT_MAX_CONTENT_BYTES = 32 * 1024 * 1024;
const DEFAULT_PAGE_SIZE = 50;

interface StoredEntry {
  raw: unknown;
  record: SecurityRequestHistoryRecord | null;
  requiresRewrite: boolean;
  discard: boolean;
}

interface SecurityRequestHistoryScope {
  scope: "global" | "project";
  projectId?: string;
}

export interface SecurityRequestHistoryQuery extends SecurityRequestHistoryScope {
  workspaceId?: string;
  kind: SecurityRequestHistoryKind;
  view?: "history" | "types";
  query?: string;
  fromTimestamp?: string;
  toTimestamp?: string;
  cursor?: string;
  limit?: number;
}

export interface SecurityRequestHistoryPage {
  records: SecurityRequestHistoryRecord[];
  summaries: SecurityRequestTypeSummary[];
  nextCursor: string | null;
  retentionDays: number;
}

export interface SecurityRequestHistoryDeleteInput extends SecurityRequestHistoryScope {
  kind: SecurityRequestHistoryKind;
  recordIds: readonly string[];
}

interface AppendBaseInput {
  projectId: string | null;
  projectName: string | null;
  workspaceId?: string;
  agentId?: string;
  allowed: boolean;
  reason: string;
  matchedRuleId: string | null;
  deniedLayer: PermissionLayerId | null;
  durationMs: number;
}

export interface AppendExternalProxyHistoryInput extends AppendBaseInput {
  source: string;
  url: string;
  method: string;
  enforcement?: "managed" | "strict";
  httpRequestContent?: SecurityHttpRequestContent;
}

export interface AppendToolAuditHistoryInput extends AppendBaseInput {
  provider: string;
  toolName: string;
  parameters?: string;
  hookStatus?: "not_run" | "allowed" | "denied" | "failed";
}

interface SecurityRequestHistoryStoreOptions {
  directory: string;
  retentionDays?: number;
  maxEntries?: number;
  maxContentBytes?: number;
  now?: () => Date;
  idFactory?: () => string;
}

function normalizedHttpRequestType(urlValue: string, method: string): SecurityHttpRequestType {
  const url = new URL(urlValue);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`Unsupported external proxy protocol: ${url.protocol}`);
  }
  let port = 80;
  if (url.port) port = Number(url.port);
  else if (url.protocol === "https:") port = 443;
  return {
    kind: "http",
    method: method.trim().toUpperCase(),
    protocol: url.protocol === "https:" ? "https" : "http",
    host: url.hostname.toLowerCase(),
    port,
    path: url.pathname || "/",
  };
}

function requestTypeKey(requestType: SecurityRequestType): string {
  return requestType.kind === "tool"
    ? `tool\u0000${requestType.provider}\u0000${requestType.toolName}\u0000${requestType.parameters ?? ""}`
    : `http\u0000${requestType.method}\u0000${requestType.protocol}\u0000${requestType.host}\u0000${requestType.port}\u0000${requestType.path}`;
}

function requestTypeCursor(requestType: SecurityRequestType): string {
  return `type-${createHash("sha256").update(requestTypeKey(requestType)).digest("hex").slice(0, 24)}`;
}

function requestTypeSearchText(requestType: SecurityRequestType): string {
  if (requestType.kind === "http") {
    return `${requestType.method} ${requestType.protocol}://${requestType.host}:${requestType.port}${requestType.path}`;
  }
  if (
    requestType.provider.toLowerCase() === "traecli" &&
    requestType.toolName.toLowerCase() === "bash" &&
    requestType.parameters?.trim()
  ) {
    return requestType.parameters;
  }
  return `${requestType.provider} ${requestType.toolName} ${requestType.parameters ?? ""}`;
}

function isPermissionLayerId(value: unknown): value is PermissionLayerId {
  return typeof value === "string" && PERMISSION_LAYER_IDS.includes(value as PermissionLayerId);
}

function optionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function nullableString(record: Record<string, unknown>, key: string): string | null {
  return optionalString(record, key) ?? null;
}

function optionalEnforcement(value: unknown): "managed" | "strict" | undefined {
  return value === "managed" || value === "strict" ? value : undefined;
}

function optionalHookStatus(
  value: unknown,
): "not_run" | "allowed" | "denied" | "failed" | undefined {
  if (value === "not_run" || value === "allowed" || value === "denied" || value === "failed") {
    return value;
  }
  return undefined;
}

function deterministicLegacyId(
  kind: SecurityRequestHistoryKind,
  line: string,
  index: number,
): string {
  return `legacy-${createHash("sha256").update(`${kind}\u0000${index}\u0000${line}`).digest("hex").slice(0, 24)}`;
}

function parseStoredHttpRequestType(value: unknown): SecurityHttpRequestType | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  if (
    candidate.kind !== "http" ||
    typeof candidate.method !== "string" ||
    (candidate.protocol !== "http" && candidate.protocol !== "https") ||
    typeof candidate.host !== "string" ||
    typeof candidate.port !== "number" ||
    typeof candidate.path !== "string"
  ) {
    return null;
  }
  return {
    kind: "http",
    method: candidate.method,
    protocol: candidate.protocol,
    host: candidate.host,
    port: candidate.port,
    path: candidate.path,
  };
}

function parseStoredToolRequestType(value: unknown): SecurityRequestType | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  if (
    candidate.kind !== "tool" ||
    typeof candidate.provider !== "string" ||
    typeof candidate.toolName !== "string"
  ) {
    return null;
  }
  return {
    kind: "tool",
    provider: candidate.provider,
    toolName: candidate.toolName,
    ...(typeof candidate.parameters === "string" ? { parameters: candidate.parameters } : {}),
  };
}

function parseLegacyRequestType(
  raw: Record<string, unknown>,
  kind: SecurityRequestHistoryKind,
): SecurityRequestType | null {
  if (kind === "external_proxy") {
    if (raw.kind !== "http") return null;
    const target = optionalString(raw, "target");
    const method = optionalString(raw, "method");
    if (!target || !method) return null;
    try {
      return normalizedHttpRequestType(target, method);
    } catch {
      return null;
    }
  }
  const provider = optionalString(raw, "provider");
  const toolName = optionalString(raw, "toolName");
  return provider && toolName ? { kind: "tool", provider, toolName } : null;
}

function requestTypeForRecord(
  raw: Record<string, unknown>,
  kind: SecurityRequestHistoryKind,
): SecurityRequestType | null {
  const stored =
    kind === "external_proxy"
      ? parseStoredHttpRequestType(raw.requestType)
      : parseStoredToolRequestType(raw.requestType);
  return stored ?? parseLegacyRequestType(raw, kind);
}

function httpContentFields(
  value: unknown,
  kind: SecurityRequestHistoryKind,
): Pick<SecurityRequestHistoryRecord, "httpRequestContent"> {
  if (kind !== "external_proxy" || value === undefined) return {};
  const parsed = SecurityHttpRequestContentSchema.safeParse(value);
  return parsed.success ? { httpRequestContent: parsed.data } : {};
}

function normalizePersistedRecord(input: {
  raw: Record<string, unknown>;
  line: string;
  index: number;
  kind: SecurityRequestHistoryKind;
}): SecurityRequestHistoryRecord | null {
  const { raw, line, index, kind } = input;
  const timestamp = optionalString(raw, "timestamp");
  if (!timestamp || !Number.isFinite(Date.parse(timestamp))) return null;
  const requestType = requestTypeForRecord(raw, kind);
  if (!requestType) return null;
  if (
    (kind === "external_proxy" && requestType.kind !== "http") ||
    (kind === "tool_audit" && requestType.kind !== "tool") ||
    typeof raw.allowed !== "boolean" ||
    typeof raw.reason !== "string"
  ) {
    return null;
  }
  const workspaceId = optionalString(raw, "workspaceId");
  const agentId = optionalString(raw, "agentId");
  const source = optionalString(raw, "source");
  const enforcement = optionalEnforcement(raw.enforcement);
  const hookStatus = optionalHookStatus(raw.hookStatus);
  const candidate = {
    id: optionalString(raw, "id") ?? deterministicLegacyId(kind, line, index),
    timestamp,
    projectId: nullableString(raw, "projectId"),
    projectName: nullableString(raw, "projectName"),
    ...(workspaceId ? { workspaceId } : {}),
    ...(agentId ? { agentId } : {}),
    kind,
    requestType,
    ...httpContentFields(raw.httpRequestContent, kind),
    ...(source ? { source } : {}),
    allowed: raw.allowed,
    reason: raw.reason,
    matchedRuleId: nullableString(raw, "matchedRuleId"),
    deniedLayer: isPermissionLayerId(raw.deniedLayer) ? raw.deniedLayer : null,
    ...(enforcement ? { enforcement } : {}),
    ...(hookStatus ? { hookStatus } : {}),
    durationMs:
      typeof raw.durationMs === "number" && Number.isFinite(raw.durationMs)
        ? Math.max(0, Math.round(raw.durationMs))
        : 0,
  };
  const parsed = SecurityRequestHistoryRecordSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

export class SecurityRequestHistoryStore {
  private readonly directory: string;
  private readonly retentionDays: number;
  private readonly maxEntries: number;
  private readonly maxContentBytes: number;
  private readonly now: () => Date;
  private readonly idFactory: () => string;

  public constructor(options: SecurityRequestHistoryStoreOptions) {
    this.directory = options.directory;
    this.retentionDays = options.retentionDays ?? DEFAULT_RETENTION_DAYS;
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.maxContentBytes = options.maxContentBytes ?? DEFAULT_MAX_CONTENT_BYTES;
    this.now = options.now ?? (() => new Date());
    this.idFactory = options.idFactory ?? randomUUID;
  }

  public async appendExternalProxy(input: AppendExternalProxyHistoryInput): Promise<void> {
    await this.append("external_proxy", {
      id: this.idFactory(),
      timestamp: this.now().toISOString(),
      projectId: input.projectId,
      projectName: input.projectName?.trim() || null,
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      ...(input.agentId ? { agentId: input.agentId } : {}),
      kind: "external_proxy",
      requestType: normalizedHttpRequestType(input.url, input.method),
      ...httpContentFields(input.httpRequestContent, "external_proxy"),
      source: input.source,
      allowed: input.allowed,
      reason: input.reason,
      matchedRuleId: input.matchedRuleId,
      deniedLayer: input.deniedLayer,
      ...(input.enforcement ? { enforcement: input.enforcement } : {}),
      durationMs: Math.max(0, Math.round(input.durationMs)),
    });
  }

  public async appendToolAudit(input: AppendToolAuditHistoryInput): Promise<void> {
    await this.append("tool_audit", {
      id: this.idFactory(),
      timestamp: this.now().toISOString(),
      projectId: input.projectId,
      projectName: input.projectName?.trim() || null,
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      ...(input.agentId ? { agentId: input.agentId } : {}),
      kind: "tool_audit",
      requestType: {
        kind: "tool",
        provider: input.provider.trim(),
        toolName: input.toolName.trim(),
        ...(input.parameters ? { parameters: input.parameters } : {}),
      },
      ...(input.hookStatus ? { hookStatus: input.hookStatus } : {}),
      allowed: input.allowed,
      reason: input.reason,
      matchedRuleId: input.matchedRuleId,
      deniedLayer: input.deniedLayer,
      durationMs: Math.max(0, Math.round(input.durationMs)),
    });
  }

  public list(input: SecurityRequestHistoryQuery): Promise<SecurityRequestHistoryPage> {
    return runAuditFileOperation(this.filePath(input.kind), async () => {
      const entries = await this.loadAndMaintain(input.kind);
      const fromTime = input.fromTimestamp ? Date.parse(input.fromTimestamp) : null;
      const toTime = input.toTimestamp ? Date.parse(input.toTimestamp) : null;
      const normalizedQuery = input.query?.trim().toLowerCase() ?? "";
      const filtered = entries
        .flatMap((entry) => (entry.record ? [entry.record] : []))
        .filter((record) => input.scope === "global" || record.projectId === input.projectId)
        .filter((record) => !input.projectId || record.projectId === input.projectId)
        .filter((record) => !input.workspaceId || record.workspaceId === input.workspaceId)
        .filter((record) => fromTime === null || Date.parse(record.timestamp) >= fromTime)
        .filter((record) => toTime === null || Date.parse(record.timestamp) <= toTime)
        .filter(
          (record) =>
            normalizedQuery.length === 0 ||
            requestTypeSearchText(record.requestType).toLowerCase().includes(normalizedQuery) ||
            (input.view !== "types" &&
              parseHttpsInspectionFailureReason(record.reason) !== null &&
              `https 解密失败 ${record.reason}`.toLowerCase().includes(normalizedQuery)),
        )
        .toReversed();
      const limit = Math.min(200, Math.max(1, input.limit ?? DEFAULT_PAGE_SIZE));
      if (input.view === "types") {
        const summaries = this.summarize(filtered);
        const cursorIndex = input.cursor
          ? summaries.findIndex(
              (summary) => requestTypeCursor(summary.requestType) === input.cursor,
            )
          : -1;
        const start = cursorIndex >= 0 ? cursorIndex + 1 : 0;
        const pageSummaries = summaries.slice(start, start + limit);
        const hasMore = start + limit < summaries.length;
        const lastSummary = pageSummaries.at(-1);
        return {
          records: [],
          summaries: pageSummaries,
          nextCursor: hasMore && lastSummary ? requestTypeCursor(lastSummary.requestType) : null,
          retentionDays: this.retentionDays,
        };
      }
      const cursorIndex = input.cursor
        ? filtered.findIndex((record) => record.id === input.cursor)
        : -1;
      const start = cursorIndex >= 0 ? cursorIndex + 1 : 0;
      const records = filtered.slice(start, start + limit);
      const hasMore = start + limit < filtered.length;
      return {
        records,
        summaries: input.view === "history" ? [] : this.summarize(filtered),
        nextCursor: hasMore ? (records.at(-1)?.id ?? null) : null,
        retentionDays: this.retentionDays,
      };
    });
  }

  public delete(input: SecurityRequestHistoryDeleteInput): Promise<{ deletedCount: number }> {
    return runAuditFileOperation(this.filePath(input.kind), async () => {
      const entries = await this.loadAndMaintain(input.kind);
      const ids = new Set(input.recordIds);
      let deletedCount = 0;
      const retained = entries.filter((entry) => {
        if (!entry.record || !ids.has(entry.record.id)) return true;
        if (input.scope === "project" && entry.record.projectId !== input.projectId) return true;
        deletedCount += 1;
        return false;
      });
      if (deletedCount > 0) await this.write(input.kind, retained);
      return { deletedCount };
    });
  }

  private append(
    kind: SecurityRequestHistoryKind,
    record: SecurityRequestHistoryRecord,
  ): Promise<void> {
    return runAuditFileOperation(this.filePath(kind), async () => {
      const entries = await this.load(kind);
      entries.push({ raw: record, record, requiresRewrite: false, discard: false });
      await this.write(kind, this.retain(entries));
    });
  }

  private summarize(
    records: readonly SecurityRequestHistoryRecord[],
  ): SecurityRequestTypeSummary[] {
    const summaries = new Map<string, SecurityRequestTypeSummary>();
    for (const record of records) {
      // An origin-only denial is a request outcome, not another CONNECT.
      if (record.reason.startsWith("https_request_denied:")) continue;
      const key = requestTypeKey(record.requestType);
      const existing = summaries.get(key);
      if (existing) {
        existing.count += 1;
        continue;
      }
      summaries.set(key, {
        requestType: record.requestType,
        count: 1,
        latestTimestamp: record.timestamp,
        latestProjectId: record.projectId,
        latestProjectName: record.projectName,
        latestAllowed: record.allowed,
      });
    }
    return [...summaries.values()];
  }

  private filePath(kind: SecurityRequestHistoryKind): string {
    return path.join(
      this.directory,
      kind === "external_proxy" ? "project-call-audit.jsonl" : "project-tool-audit.jsonl",
    );
  }

  private async load(kind: SecurityRequestHistoryKind): Promise<StoredEntry[]> {
    const filePath = this.filePath(kind);
    let contents: string;
    try {
      contents = await readFile(filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    return contents
      .split("\n")
      .filter(Boolean)
      .flatMap((line, index): StoredEntry[] => {
        try {
          const raw = JSON.parse(line) as unknown;
          if (!raw || typeof raw !== "object") return [];
          const rawRecord = raw as Record<string, unknown>;
          const record = normalizePersistedRecord({
            raw: rawRecord,
            line,
            index,
            kind,
          });
          if (!record && (kind === "tool_audit" || rawRecord.kind !== "rpc")) {
            return [{ raw, record: null, requiresRewrite: true, discard: true }];
          }
          const requestTypeKind =
            rawRecord.requestType && typeof rawRecord.requestType === "object"
              ? (rawRecord.requestType as { kind?: unknown }).kind
              : null;
          const normalized =
            rawRecord.kind === kind &&
            typeof rawRecord.id === "string" &&
            (kind === "external_proxy" ? requestTypeKind === "http" : requestTypeKind === "tool");
          const invalidContent =
            rawRecord.httpRequestContent !== undefined && !record?.httpRequestContent;
          return [
            {
              raw,
              record,
              requiresRewrite: Boolean(record) && (!normalized || invalidContent),
              discard: false,
            },
          ];
        } catch {
          return [];
        }
      });
  }

  private async loadAndMaintain(kind: SecurityRequestHistoryKind): Promise<StoredEntry[]> {
    const entries = await this.load(kind);
    const retained = this.retain(entries);
    const needsRewrite =
      retained.length !== entries.length || retained.some((entry) => entry.requiresRewrite);
    if (needsRewrite) await this.write(kind, retained);
    return retained;
  }

  private retain(entries: readonly StoredEntry[]): StoredEntry[] {
    const cutoff = this.now().getTime() - this.retentionDays * 24 * 60 * 60 * 1_000;
    const retained = entries.filter(
      (entry) => !entry.discard && (!entry.record || Date.parse(entry.record.timestamp) >= cutoff),
    );
    let historyCount = retained.reduce((count, entry) => count + (entry.record ? 1 : 0), 0);
    const capped = retained.filter((entry) => {
      if (!entry.record || historyCount <= this.maxEntries) return true;
      historyCount -= 1;
      return false;
    });
    const sizes = capped.map((entry) =>
      entry.record?.httpRequestContent
        ? Buffer.byteLength(JSON.stringify(entry.record.httpRequestContent))
        : 0,
    );
    let contentBytes = sizes.reduce((total, size) => total + size, 0);
    return capped.map((entry, index) => {
      if (contentBytes <= this.maxContentBytes || !entry.record?.httpRequestContent) return entry;
      contentBytes -= sizes[index]!;
      const { httpRequestContent: _content, ...record } = entry.record;
      return { raw: entry.raw, record, requiresRewrite: true, discard: entry.discard };
    });
  }

  private async write(
    kind: SecurityRequestHistoryKind,
    entries: readonly StoredEntry[],
  ): Promise<void> {
    const filePath = this.filePath(kind);
    const temporaryPath = `${filePath}.tmp`;
    const lines = entries.map((entry) => JSON.stringify(entry.record ?? entry.raw));
    await mkdir(this.directory, { recursive: true });
    await writeFile(temporaryPath, lines.join("\n") + (lines.length > 0 ? "\n" : ""), {
      encoding: "utf8",
      mode: 0o600,
    });
    await rename(temporaryPath, filePath);
  }
}
