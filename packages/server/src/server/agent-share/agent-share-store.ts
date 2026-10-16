import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { z } from "zod";

export const AGENT_SHARE_ID_PATTERN = /^shr_[A-Za-z0-9_-]{32,64}$/u;

const AgentShareMessageSchema = z.object({
  role: z.enum(["user", "assistant", "reasoning", "tool", "error"]),
  text: z.string(),
  timestamp: z.string(),
});

const AgentShareSnapshotSchema = z.object({
  version: z.literal(1),
  id: z.string().regex(AGENT_SHARE_ID_PATTERN),
  agentId: z.string().min(1),
  title: z.string(),
  createdAt: z.string(),
  messages: z.array(AgentShareMessageSchema),
});

export type AgentShareMessage = z.infer<typeof AgentShareMessageSchema>;
export type AgentShareSnapshot = z.infer<typeof AgentShareSnapshotSchema>;

export interface CreateAgentShareInput {
  agentId: string;
  title: string;
  messages: AgentShareMessage[];
}

interface AgentShareStoreOptions {
  directory: string;
  idFactory?: () => string;
  now?: () => Date;
}

function createShareId(): string {
  return `shr_${randomBytes(32).toString("base64url")}`;
}

export class AgentShareStore {
  private readonly directory: string;
  private readonly idFactory: () => string;
  private readonly now: () => Date;

  public constructor(options: AgentShareStoreOptions) {
    this.directory = options.directory;
    this.idFactory = options.idFactory ?? createShareId;
    this.now = options.now ?? (() => new Date());
    mkdirSync(this.directory, { recursive: true });
  }

  public create(input: CreateAgentShareInput): AgentShareSnapshot {
    const snapshot = AgentShareSnapshotSchema.parse({
      version: 1,
      id: this.idFactory(),
      agentId: input.agentId,
      title: input.title,
      createdAt: this.now().toISOString(),
      messages: input.messages,
    });
    const filePath = this.filePath(snapshot.id);
    const temporaryPath = `${filePath}.tmp`;
    writeFileSync(temporaryPath, `${JSON.stringify(snapshot, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    renameSync(temporaryPath, filePath);
    return snapshot;
  }

  public get(shareId: string): AgentShareSnapshot | null {
    const filePath = this.filePathOrNull(shareId);
    if (!filePath || !existsSync(filePath)) return null;
    try {
      return AgentShareSnapshotSchema.parse(JSON.parse(readFileSync(filePath, "utf8")));
    } catch {
      return null;
    }
  }

  public delete(shareId: string): boolean {
    const filePath = this.filePathOrNull(shareId);
    if (!filePath || !existsSync(filePath)) return false;
    unlinkSync(filePath);
    return true;
  }

  private filePath(shareId: string): string {
    const filePath = this.filePathOrNull(shareId);
    if (!filePath) throw new Error("Invalid Agent share id");
    return filePath;
  }

  private filePathOrNull(shareId: string): string | null {
    return AGENT_SHARE_ID_PATTERN.test(shareId)
      ? path.join(this.directory, `${shareId}.json`)
      : null;
  }
}
