import { StoreOperations, readOptionalFile } from "../channels/async-storage.js";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import type { PaseoMemoryScope, PaseoMemoryState } from "@getpaseo/protocol/messages";
import type { AgentTimelineItem } from "../agent/agent-sdk-types.js";
import { writePrivateFileAtomic } from "../private-files.js";
import { effectiveMemoryStatus, isMemoryScopeVisible } from "./memory-model.js";

const MAX_TARGETS = 4096;
const MAX_READS = 128;
const MAX_CALLS = 512;
const MAX_RECENT_AUDITS = 500;
const MAX_ARCHIVE_BYTES = 2 * 1024 * 1024;
const RETENTION_MS = 30 * 86_400_000;
const AuditSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  turnId: z.string().optional(),
  assistantMessageId: z.string().optional(),
  createdAt: z.string(),
  outcome: z.enum(["completed", "failed", "canceled"]),
  status: z.enum([
    "disabled",
    "no_visible_memory",
    "not_observed",
    "overview_checked",
    "details_read",
    "read_failed",
  ]),
  totalDocumentRead: z.boolean(),
  overviewPaths: z.array(z.string()).max(MAX_READS),
  memoryIds: z.array(z.string()).max(MAX_READS),
  failedPaths: z.array(z.string()).max(MAX_READS),
  truncated: z.boolean(),
});
export type MemoryReadAuditRecord = z.infer<typeof AuditSchema>;
type Target = { type: "total" } | { type: "overview" } | { type: "detail"; memoryId: string };

export class MemoryReadAudit {
  private readonly targets = new Map<string, Target>();
  private readonly calls = new Set<string>();
  private readonly overviewPaths = new Set<string>();
  private readonly memoryIds = new Set<string>();
  private readonly failedPaths = new Set<string>();
  private totalDocumentRead = false;
  private truncated = false;
  private visibleOverviewCount = 0;
  private readonly input: { agentId: string; cwd: string; enabled: boolean };

  constructor(input: {
    agentId: string;
    cwd: string;
    enabled: boolean;
    state: PaseoMemoryState;
    scopes: readonly PaseoMemoryScope[];
    totalDocumentPath: string;
  }) {
    this.input = { agentId: input.agentId, cwd: input.cwd, enabled: input.enabled };
    if (!input.enabled) return;
    this.addTarget(input.totalDocumentPath, { type: "total" });
    for (const document of input.state.overviewDocuments ?? []) {
      if (!isMemoryScopeVisible(document.scope, input.scopes)) continue;
      this.visibleOverviewCount++;
      this.addTarget(document.path, { type: "overview" });
    }
    for (const detail of input.state.details) {
      if (effectiveMemoryStatus(detail) !== "active") continue;
      // The primary path may belong to another scope of the same logical memory.
      for (const document of detail.scopeDocuments ?? []) {
        if (isMemoryScopeVisible(document.scope, input.scopes)) {
          this.addTarget(document.path, { type: "detail", memoryId: detail.id });
        }
      }
    }
  }

  observe(item: AgentTimelineItem): void {
    if (!this.input.enabled || item.type !== "tool_call" || item.status === "running") return;
    const result = observedRead(item, this.input.cwd);
    if (!result) return;
    const { absolutePath, succeeded } = result;
    const target = this.targets.get(absolutePath);
    if (!target) return;
    if (this.calls.has(item.callId)) return;
    if (this.calls.size >= MAX_CALLS) {
      this.truncated = true;
      return;
    }
    this.calls.add(item.callId);
    if (!succeeded) {
      this.addRead(this.failedPaths, absolutePath);
    } else if (target.type === "total") {
      this.totalDocumentRead = true;
    } else if (target.type === "overview") {
      this.addRead(this.overviewPaths, absolutePath);
    } else {
      this.addRead(this.memoryIds, target.memoryId);
    }
  }

  finish(input: {
    outcome: MemoryReadAuditRecord["outcome"];
    turnId?: string;
    assistantMessageId?: string;
  }): MemoryReadAuditRecord {
    return {
      id: randomUUID(),
      agentId: this.input.agentId,
      createdAt: new Date().toISOString(),
      status: this.status(),
      totalDocumentRead: this.totalDocumentRead,
      overviewPaths: [...this.overviewPaths],
      memoryIds: [...this.memoryIds],
      failedPaths: [...this.failedPaths],
      truncated: this.truncated,
      ...input,
    };
  }

  private status(): MemoryReadAuditRecord["status"] {
    if (!this.input.enabled) return "disabled";
    if (this.memoryIds.size > 0) return "details_read";
    if (this.overviewPaths.size > 0) return "overview_checked";
    if (this.failedPaths.size > 0) return "read_failed";
    if (this.visibleOverviewCount === 0) return "no_visible_memory";
    return "not_observed";
  }

  private addTarget(filePath: string, target: Target): void {
    if (this.targets.size >= MAX_TARGETS) {
      this.truncated = true;
      return;
    }
    this.targets.set(path.resolve(this.input.cwd, filePath), target);
  }

  private addRead(values: Set<string>, value: string): void {
    if (values.size >= MAX_READS) {
      this.truncated = true;
      return;
    }
    values.add(value);
  }
}

export class MemoryReadAuditStore {
  readonly path: string;
  private readonly operations = new StoreOperations();
  constructor(paseoHome: string) {
    this.path = path.join(paseoHome, "memory", "read-audits", "recent.json");
  }

  async append(record: MemoryReadAuditRecord): Promise<void> {
    await this.operations.run(async () => await this.appendRecord(record));
  }

  private async appendRecord(record: MemoryReadAuditRecord): Promise<void> {
    const cutoff = Date.now() - RETENTION_MS;
    const contents = await readOptionalFile(this.path);
    const previous: unknown = contents === null ? [] : JSON.parse(contents);
    const records = (Array.isArray(previous) ? previous : [])
      .slice(-MAX_RECENT_AUDITS)
      .flatMap((value) => {
        const parsed = AuditSchema.safeParse(value);
        return parsed.success ? [parsed.data] : [];
      });
    records.push(AuditSchema.parse(record));
    const retained = records
      .filter((value) => Date.parse(value.createdAt) >= cutoff)
      .slice(-MAX_RECENT_AUDITS);
    const serialized: string[] = [];
    let bytes = 2;
    for (let index = retained.length - 1; index >= 0; index--) {
      const value = JSON.stringify(retained[index]);
      const addedBytes = Buffer.byteLength(value) + (serialized.length > 0 ? 1 : 0);
      if (bytes + addedBytes > MAX_ARCHIVE_BYTES) break;
      serialized.push(value);
      bytes += addedBytes;
    }
    await writePrivateFileAtomic(this.path, `[${serialized.toReversed().join(",")}]`);
  }
}

function literalCatPath(command: string): string | undefined {
  // No shell evaluation: pipelines, multiple files, expansions and scripts remain unobserved.
  const match =
    /^(?:cat|\/bin\/cat|\/usr\/bin\/cat)\s+(?:--\s+)?(?:'([^'\r\n]+)'|"([^"$`\\\r\n]+)"|([^\s'"\\$`;&|<>()*?{}[\]~]+))\s*$/u.exec(
      command,
    );
  const filePath = match?.[1] ?? match?.[2] ?? match?.[3];
  return filePath && !filePath.startsWith("-") ? filePath : undefined;
}

function observedRead(
  item: Extract<AgentTimelineItem, { type: "tool_call" }>,
  cwd: string,
): { absolutePath: string; succeeded: boolean } | null {
  const detail = item.detail;
  if (detail.type === "read") {
    if (item.status === "completed" && !detail.content?.trim()) return null;
    return {
      absolutePath: path.resolve(cwd, detail.filePath),
      succeeded: item.status === "completed",
    };
  }
  if (detail.type !== "shell") return null;
  const filePath = literalCatPath(detail.command);
  if (!filePath) return null;
  if (item.status === "completed") {
    if (detail.exitCode == null) return null;
    if (detail.exitCode === 0 && !detail.output?.trim()) return null;
  }
  return {
    absolutePath: path.resolve(detail.cwd ?? cwd, filePath),
    succeeded: item.status === "completed" && detail.exitCode === 0,
  };
}
