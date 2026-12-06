import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
  ProjectCallPermissionDecision,
  ProjectCallRequest,
  ProjectHttpsControlLevel,
  SecurityHttpRequestContent,
} from "@getpaseo/protocol/messages";
import { formatHttpsInspectionFailureReason } from "@getpaseo/protocol/security/request-history-rpc-schemas";
import { SecurityRequestHistoryStore } from "./security-request-history-store.js";
import { runAuditFileOperation } from "./audit-file-operations.js";

export interface ProjectCallAuditRecord {
  timestamp: string;
  projectId: string;
  projectName?: string;
  workspaceId?: string;
  agentId?: string;
  taskId?: string;
  source: string;
  kind: ProjectCallRequest["kind"];
  target: string;
  method?: string;
  allowed: boolean;
  reason: ProjectCallPermissionDecision["reason"];
  matchedRuleId: string | null;
  deniedLayer?: ProjectCallPermissionDecision["deniedLayer"];
  enforcement: ProjectCallPermissionDecision["enforcement"];
  durationMs: number;
}

export interface AppendProjectCallAuditInput {
  projectId: string;
  projectName?: string;
  workspaceId?: string;
  agentId?: string;
  taskId?: string;
  source: string;
  request: ProjectCallRequest;
  httpRequestContent?: SecurityHttpRequestContent;
  httpReason?: string;
  decision: ProjectCallPermissionDecision;
  durationMs: number;
}

export interface HttpsInspectionFailure {
  destination: string;
  source: string;
  code: string;
  controlLevel: ProjectHttpsControlLevel;
  durationMs: number;
}

export class ProjectCallAuditStore {
  public readonly filePath: string;
  private readonly maxEntries: number;
  private readonly securityHistory: SecurityRequestHistoryStore;

  public constructor(input: { directory: string; maxEntries?: number }) {
    this.filePath = path.join(input.directory, "project-call-audit.jsonl");
    this.maxEntries = input.maxEntries ?? 2_000;
    this.securityHistory = new SecurityRequestHistoryStore({
      directory: input.directory,
      ...(input.maxEntries !== undefined ? { maxEntries: input.maxEntries } : {}),
    });
  }

  public async append(input: AppendProjectCallAuditInput): Promise<void> {
    if (input.request.kind === "http") {
      await this.securityHistory.appendExternalProxy({
        projectId: input.projectId,
        projectName: input.projectName ?? null,
        ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
        ...(input.agentId ? { agentId: input.agentId } : {}),
        source: input.source,
        url: input.request.url,
        method: input.request.method,
        ...(input.httpRequestContent ? { httpRequestContent: input.httpRequestContent } : {}),
        allowed: input.decision.allowed,
        reason: input.httpReason ?? input.decision.reason,
        matchedRuleId: input.decision.matchedRuleId,
        deniedLayer: input.decision.deniedLayer ?? null,
        enforcement: input.decision.enforcement,
        durationMs: input.durationMs,
      });
      return;
    }
    const record: ProjectCallAuditRecord = {
      timestamp: new Date().toISOString(),
      projectId: input.projectId,
      ...(input.projectName ? { projectName: input.projectName } : {}),
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      ...(input.agentId ? { agentId: input.agentId } : {}),
      ...(input.taskId ? { taskId: input.taskId } : {}),
      source: input.source,
      kind: "rpc",
      target: input.request.target,
      allowed: input.decision.allowed,
      reason: input.decision.reason,
      matchedRuleId: input.decision.matchedRuleId,
      ...(input.decision.deniedLayer !== undefined
        ? { deniedLayer: input.decision.deniedLayer }
        : {}),
      enforcement: input.decision.enforcement,
      durationMs: Math.max(0, Math.round(input.durationMs)),
    };
    return runAuditFileOperation(this.filePath, async () => {
      const records = await this.readRawRecords();
      records.push(record);
      const retained = records.slice(-this.maxEntries);
      const temporaryPath = `${this.filePath}.tmp`;
      await mkdir(path.dirname(this.filePath), { recursive: true });
      await writeFile(
        temporaryPath,
        retained.map((entry) => JSON.stringify(entry)).join("\n") +
          (retained.length > 0 ? "\n" : ""),
        { encoding: "utf8", mode: 0o600 },
      );
      await rename(temporaryPath, this.filePath);
    });
  }

  public appendHttpsInspectionFailure(
    input: HttpsInspectionFailure & {
      projectId: string;
      projectName: string;
      workspaceId?: string;
    },
  ): Promise<void> {
    return this.securityHistory.appendExternalProxy({
      projectId: input.projectId,
      projectName: input.projectName,
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      source: input.source,
      url: input.destination,
      method: "CONNECT",
      allowed: false,
      reason: formatHttpsInspectionFailureReason(input.controlLevel, input.code),
      matchedRuleId: null,
      deniedLayer: null,
      durationMs: input.durationMs,
    });
  }

  public list(
    input: { projectId?: string; limit?: number } = {},
  ): Promise<ProjectCallAuditRecord[]> {
    return runAuditFileOperation(this.filePath, async () => {
      const records = await this.readAll();
      const filtered = input.projectId
        ? records.filter((record) => record.projectId === input.projectId)
        : records;
      return filtered.slice(-(input.limit ?? this.maxEntries));
    });
  }

  private async readRawRecords(): Promise<unknown[]> {
    let contents: string;
    try {
      contents = await readFile(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    return contents
      .split("\n")
      .filter(Boolean)
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as unknown];
        } catch {
          return [];
        }
      });
  }

  private async readAll(): Promise<ProjectCallAuditRecord[]> {
    return (await this.readRawRecords()).flatMap((raw) => {
      try {
        if (!raw || typeof raw !== "object") return [];
        const parsed = raw as Record<string, unknown>;
        const requestType = parsed.requestType as
          | {
              kind?: string;
              method?: string;
              protocol?: string;
              host?: string;
              port?: number;
              path?: string;
            }
          | undefined;
        if (parsed.kind !== "external_proxy" || requestType?.kind !== "http") {
          return [parsed as unknown as ProjectCallAuditRecord];
        }
        const history = parsed as unknown as {
          timestamp: string;
          projectId: string;
          projectName?: string;
          workspaceId?: string;
          agentId?: string;
          source?: string;
          requestType: {
            kind?: string;
            method?: string;
            protocol?: string;
            host?: string;
            port?: number;
            path?: string;
          };
          allowed: boolean;
          reason: ProjectCallPermissionDecision["reason"];
          matchedRuleId: string | null;
          deniedLayer?: ProjectCallPermissionDecision["deniedLayer"];
          enforcement?: ProjectCallPermissionDecision["enforcement"];
          durationMs: number;
        };
        const defaultPort =
          (requestType.protocol === "https" && requestType.port === 443) ||
          (requestType.protocol === "http" && requestType.port === 80);
        return [
          {
            timestamp: history.timestamp,
            projectId: history.projectId,
            ...(history.projectName ? { projectName: history.projectName } : {}),
            ...(history.workspaceId ? { workspaceId: history.workspaceId } : {}),
            ...(history.agentId ? { agentId: history.agentId } : {}),
            source: history.source ?? "external_proxy",
            kind: "http" as const,
            target: `${requestType.protocol}://${requestType.host}${
              defaultPort ? "" : `:${requestType.port}`
            }${requestType.path}`,
            method: requestType.method,
            allowed: history.allowed,
            reason: history.reason,
            matchedRuleId: history.matchedRuleId,
            ...(history.deniedLayer ? { deniedLayer: history.deniedLayer } : {}),
            enforcement: history.enforcement ?? "managed",
            durationMs: history.durationMs,
          },
        ];
      } catch {
        return [];
      }
    });
  }
}
