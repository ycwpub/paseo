import { randomBytes } from "node:crypto";
import { readFile, unlink } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { writePrivateFileAtomic } from "../private-files.js";
import { AsyncQueue } from "../plugin/async-io.js";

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
  imageBase64: z
    .string()
    .max(12 * 1024 * 1024)
    .optional(),
});

export type AgentShareMessage = z.infer<typeof AgentShareMessageSchema>;
export type AgentShareSnapshot = z.infer<typeof AgentShareSnapshotSchema>;

export interface CreateAgentShareInput {
  agentId: string;
  title: string;
  messages: AgentShareMessage[];
  imageBase64?: string;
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
  private readonly operations = new AsyncQueue();
  private readonly directory: string;
  private readonly idFactory: () => string;
  private readonly now: () => Date;

  public constructor(options: AgentShareStoreOptions) {
    this.directory = options.directory;
    this.idFactory = options.idFactory ?? createShareId;
    this.now = options.now ?? (() => new Date());
  }

  public create(input: CreateAgentShareInput): Promise<AgentShareSnapshot> {
    return this.operations.run(async () => {
      const snapshot = AgentShareSnapshotSchema.parse({
        version: 1,
        id: this.idFactory(),
        agentId: input.agentId,
        title: input.title,
        createdAt: this.now().toISOString(),
        messages: input.messages,
        imageBase64: input.imageBase64,
      });
      const filePath = this.filePath(snapshot.id);
      await writePrivateFileAtomic(filePath, `${JSON.stringify(snapshot, null, 2)}\n`);
      return snapshot;
    });
  }

  public get(shareId: string): Promise<AgentShareSnapshot | null> {
    return this.operations.run(async () => {
      const filePath = this.filePathOrNull(shareId);
      if (!filePath) return null;
      try {
        return AgentShareSnapshotSchema.parse(JSON.parse(await readFile(filePath, "utf8")));
      } catch {
        return null;
      }
    });
  }

  public delete(shareId: string): Promise<boolean> {
    return this.operations.run(async () => {
      const filePath = this.filePathOrNull(shareId);
      if (!filePath) return false;
      try {
        await unlink(filePath);
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
        throw error;
      }
    });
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
