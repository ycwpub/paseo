import { StoreOperations, pathExists } from "../channels/async-storage.js";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type pino from "pino";
import { z } from "zod";
import {
  AssistantCreateInputSchema,
  AssistantSchema,
  AssistantUpdateInputSchema,
  type Assistant,
  type AssistantCreateInput,
  type AssistantUpdateInput,
} from "@getpaseo/protocol/messages";
import { ensurePrivateFileAsync, writePrivateFileAtomic } from "../private-files.js";
import {
  applyAssistantMemoryFileEdits,
  cleanAssistantMemorySource,
  materializeAssistantMemoryFiles,
  removeAssistantMemoryFiles,
  removeAssistantMemorySourceFiles,
} from "./assistant-memory-files.js";

const ASSISTANT_STORE_VERSION = 1;

const AssistantStorePayloadSchema = z.object({
  version: z.literal(ASSISTANT_STORE_VERSION),
  assistants: z.array(AssistantSchema),
});

type AssistantStorePayload = z.infer<typeof AssistantStorePayloadSchema>;

function createDefaultPayload(): AssistantStorePayload {
  return { version: ASSISTANT_STORE_VERSION, assistants: [] };
}

function clonePayload(payload: AssistantStorePayload): AssistantStorePayload {
  return AssistantStorePayloadSchema.parse(JSON.parse(JSON.stringify(payload)));
}

function nowIso(): string {
  return new Date().toISOString();
}

function appendMemory(currentMemory: string, memoryAppend: string | undefined): string {
  if (memoryAppend === undefined) {
    return cleanAssistantMemorySource(currentMemory);
  }
  const normalizedAppend = cleanAssistantMemorySource(memoryAppend);
  if (normalizedAppend.length === 0) {
    return cleanAssistantMemorySource(currentMemory);
  }
  const normalizedCurrent = cleanAssistantMemorySource(currentMemory);
  if (normalizedCurrent.length === 0) {
    return normalizedAppend;
  }
  return `${normalizedCurrent}\n\n${normalizedAppend}`;
}

function hasNonEmptyMemoryAppend(memoryAppend: string | undefined): boolean {
  return memoryAppend !== undefined && cleanAssistantMemorySource(memoryAppend).length > 0;
}

export class AssistantStore {
  async initialize(): Promise<void> {
    return await this.operations.run(async () => {
      if (!this.loaded) await this.load();
    });
  }

  private readonly operations = new StoreOperations();
  static async open(options: { paseoHome: string; logger: pino.Logger }): Promise<AssistantStore> {
    const store = new AssistantStore(options);
    await store.initialize();
    return store;
  }

  private readonly filePath: string;
  private readonly paseoHome: string;
  private readonly logger: pino.Logger;
  private loaded = false;
  private payload: AssistantStorePayload = createDefaultPayload();

  constructor(options: { paseoHome: string; logger: pino.Logger }) {
    this.paseoHome = options.paseoHome;
    this.filePath = path.join(options.paseoHome, "assistants.json");
    this.logger = options.logger.child({ module: "assistant-store" });
  }

  getFilePath(): string {
    return this.filePath;
  }

  list(): Assistant[] {
    this.ensureLoaded();
    return clonePayload(this.payload).assistants;
  }

  get(id: string): Assistant | null {
    this.ensureLoaded();
    return this.payload.assistants.find((assistant) => assistant.id === id) ?? null;
  }

  async create(input: AssistantCreateInput): Promise<Assistant> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const parsed = AssistantCreateInputSchema.parse(input);
      const timestamp = nowIso();
      const id = randomUUID();
      const memory = cleanAssistantMemorySource(parsed.memory ?? "");
      const memoryEnabled = parsed.memoryEnabled ?? false;
      const materializedMemory = await materializeAssistantMemoryFiles({
        paseoHome: this.paseoHome,
        assistantId: id,
        memoryEnabled,
        memory,
      });
      const assistant = AssistantSchema.parse({
        id,
        name: (parsed.name ?? "").trim(),
        description: parsed.description?.trim() ?? "",
        prompt: parsed.prompt,
        memoryEnabled,
        memory,
        memorySummary: materializedMemory.memorySummary,
        memoryFiles: materializedMemory.memoryFiles,
        knowledge: parsed.knowledge,
        resourceSelection: parsed.resourceSelection,
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      await this.replaceAndPersist({
        ...this.payload,
        assistants: [...this.payload.assistants, assistant],
      });
      return assistant;
    });
  }

  async update(input: AssistantUpdateInput): Promise<Assistant | null> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const parsed = AssistantUpdateInputSchema.parse(input);
      const index = this.payload.assistants.findIndex((assistant) => assistant.id === parsed.id);
      if (index < 0) {
        return null;
      }
      const current = this.payload.assistants[index]!;
      const memoryEnabled = parsed.memoryEnabled ?? current.memoryEnabled;
      const memoryAppendChanged = hasNonEmptyMemoryAppend(parsed.memoryAppend);
      const memory =
        parsed.memory !== undefined
          ? cleanAssistantMemorySource(parsed.memory)
          : appendMemory(current.memory, parsed.memoryAppend);
      const memorySourceChanged =
        parsed.memory !== undefined ||
        memoryAppendChanged ||
        (parsed.memoryEnabled !== undefined && parsed.memoryEnabled !== current.memoryEnabled);
      const memoryArtifactsEdited =
        parsed.memorySummary !== undefined || parsed.memoryDetailFileEdits !== undefined;
      let materializedMemory = memorySourceChanged
        ? await materializeAssistantMemoryFiles({
            paseoHome: this.paseoHome,
            assistantId: current.id,
            memoryEnabled,
            memory,
          })
        : {
            memorySummary: current.memorySummary,
            memoryFiles: current.memoryFiles,
          };
      if (!memoryEnabled || memory.trim().length === 0) {
        await removeAssistantMemorySourceFiles(this.paseoHome, current.id);
        materializedMemory = {
          memorySummary: "",
          memoryFiles: { summaryPath: "", detailFiles: [] },
        };
      } else if (memoryArtifactsEdited) {
        materializedMemory = await applyAssistantMemoryFileEdits({
          memorySummary: materializedMemory.memorySummary,
          memoryFiles: materializedMemory.memoryFiles,
          summaryContent: parsed.memorySummary,
          detailFileEdits: parsed.memoryDetailFileEdits,
        });
      }
      const assistant = AssistantSchema.parse({
        ...current,
        ...(parsed.name !== undefined ? { name: parsed.name.trim() } : {}),
        ...(parsed.description !== undefined ? { description: parsed.description.trim() } : {}),
        ...(parsed.prompt !== undefined ? { prompt: parsed.prompt } : {}),
        memoryEnabled,
        memory,
        memorySummary: materializedMemory.memorySummary,
        memoryFiles: materializedMemory.memoryFiles,
        ...(parsed.knowledge !== undefined ? { knowledge: parsed.knowledge } : {}),
        ...(parsed.resourceSelection !== undefined
          ? { resourceSelection: parsed.resourceSelection }
          : {}),
        updatedAt: nowIso(),
      });
      const assistants = [...this.payload.assistants];
      assistants[index] = assistant;
      await this.replaceAndPersist({ ...this.payload, assistants });
      return assistant;
    });
  }

  async delete(id: string): Promise<boolean> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const assistants = this.payload.assistants.filter((assistant) => assistant.id !== id);
      if (assistants.length === this.payload.assistants.length) {
        return false;
      }
      await removeAssistantMemoryFiles(this.paseoHome, id);
      await rm(path.join(this.paseoHome, "assistants", id, "knowledge"), {
        recursive: true,
        force: true,
      });
      await this.replaceAndPersist({ ...this.payload, assistants });
      return true;
    });
  }

  private ensureLoaded(): void {
    this.operations.assertAvailable();
    if (!this.loaded) throw new Error("AssistantStore is not loaded; await AssistantStore.open()");
  }
  private async load(): Promise<void> {
    if (!(await pathExists(this.filePath))) {
      this.payload = createDefaultPayload();
      this.loaded = true;
      return;
    }
    await ensurePrivateFileAsync(this.filePath);
    const raw = await readFile(this.filePath, "utf8");
    try {
      this.payload = await this.migrateMemoryFiles(
        AssistantStorePayloadSchema.parse(JSON.parse(raw)),
      );
    } catch (error) {
      this.logger.error({ err: error, filePath: this.filePath }, "Failed to parse assistant store");
      throw error;
    }
    this.loaded = true;
  }

  private async replaceAndPersist(payload: AssistantStorePayload): Promise<void> {
    const parsed = AssistantStorePayloadSchema.parse(payload);
    await writePrivateFileAtomic(this.filePath, JSON.stringify(parsed, null, 2));
    this.payload = parsed;
    this.loaded = true;
  }

  private async migrateMemoryFiles(payload: AssistantStorePayload): Promise<AssistantStorePayload> {
    let changed = false;
    const assistants = await Promise.all(
      payload.assistants.map(async (assistant) => {
        const memory = cleanAssistantMemorySource(assistant.memory);
        const materializedMemory = await materializeAssistantMemoryFiles({
          paseoHome: this.paseoHome,
          assistantId: assistant.id,
          memoryEnabled: assistant.memoryEnabled,
          memory,
        });
        const next = AssistantSchema.parse({
          ...assistant,
          memory,
          memorySummary: materializedMemory.memorySummary,
          memoryFiles: materializedMemory.memoryFiles,
        });
        if (JSON.stringify(next) !== JSON.stringify(assistant)) {
          changed = true;
        }
        return next;
      }),
    );
    const nextPayload = { ...payload, assistants };
    if (changed) {
      await writePrivateFileAtomic(this.filePath, JSON.stringify(nextPayload, null, 2));
    }
    return nextPayload;
  }
}
