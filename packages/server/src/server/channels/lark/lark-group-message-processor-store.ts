import { StoreOperations, pathExists } from "../async-storage.js";
import { randomUUID } from "node:crypto";
import { parseLarkAnswerCardActions } from "@getpaseo/protocol/channel/lark/answer-card-actions";
import { assertCandidateListSingleProviderForWrite } from "@getpaseo/protocol/model-scenarios";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  LarkGroupMessageProcessorCreateInputSchema,
  LarkGroupMessageProcessorSchema,
  LarkGroupMessageProcessorUpdateInputSchema,
  hasLarkGroupProcessorBashCompatibleRules,
  LARK_GROUP_PROCESSOR_BASH_RULE_ERROR,
  type LarkGroupMessageProcessor,
  type LarkGroupMessageProcessorCreateInput,
  type LarkGroupMessageProcessorUpdateInput,
} from "@getpaseo/protocol/messages";

import { ensurePrivateFileAsync, writePrivateFileAtomic } from "../../private-files.js";
import { migrateLarkTriggerRules } from "@getpaseo/protocol/channel/lark/trigger-rules";

const STORE_VERSION = 1;
const PayloadSchema = z.object({
  version: z.literal(STORE_VERSION),
  processors: z.array(LarkGroupMessageProcessorSchema),
});
type Payload = z.infer<typeof PayloadSchema>;

function cloneProcessor(processor: LarkGroupMessageProcessor): LarkGroupMessageProcessor {
  return LarkGroupMessageProcessorSchema.parse({
    ...JSON.parse(JSON.stringify(processor)),
    replyMentionSender: processor.replyMentionSender !== false,
    voiceMessageEnabled: processor.voiceMessageEnabled === true,
  });
}

export class LarkGroupMessageProcessorStore {
  async initialize(): Promise<void> {
    return await this.operations.run(async () => {
      if (!this.loaded) await this.load();
    });
  }

  private readonly operations = new StoreOperations();
  static async open(paseoHome: string): Promise<LarkGroupMessageProcessorStore> {
    const store = new LarkGroupMessageProcessorStore(paseoHome);
    await store.initialize();
    return store;
  }

  private readonly filePath: string;
  private loaded = false;
  private payload: Payload = { version: STORE_VERSION, processors: [] };

  constructor(paseoHome: string) {
    this.filePath = path.join(paseoHome, "channels", "lark-group-processors.json");
  }

  list(): LarkGroupMessageProcessor[] {
    this.ensureLoaded();
    // Switching or editing a processor must not move another one under the pointer.
    return this.payload.processors
      .map(cloneProcessor)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  get(id: string): LarkGroupMessageProcessor | null {
    this.ensureLoaded();
    const processor = this.payload.processors.find((entry) => entry.id === id);
    return processor ? cloneProcessor(processor) : null;
  }

  async create(
    input: LarkGroupMessageProcessorCreateInput,
    now: string,
  ): Promise<LarkGroupMessageProcessor> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      if (!hasLarkGroupProcessorBashCompatibleRules(input))
        throw new Error(LARK_GROUP_PROCESSOR_BASH_RULE_ERROR);
      if (input.answerCardActions != null) parseLarkAnswerCardActions(input.answerCardActions);
      assertCandidateListSingleProviderForWrite(input.target?.models);
      const processor = migrateLarkTriggerRules(
        LarkGroupMessageProcessorSchema.parse({
          ...LarkGroupMessageProcessorCreateInputSchema.parse(input),
          replyMentionSender: input.replyMentionSender !== false,
          voiceMessageEnabled: input.voiceMessageEnabled === true,
          id: randomUUID(),
          createdAt: now,
          updatedAt: now,
        }),
      );
      await this.persist([...this.payload.processors, processor]);
      return cloneProcessor(processor);
    });
  }

  async update(
    id: string,
    input: LarkGroupMessageProcessorUpdateInput,
    now: string,
  ): Promise<LarkGroupMessageProcessor | null> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const index = this.payload.processors.findIndex((entry) => entry.id === id);
      if (index < 0) return null;
      if (!hasLarkGroupProcessorBashCompatibleRules(input))
        throw new Error(LARK_GROUP_PROCESSOR_BASH_RULE_ERROR);
      const current = this.payload.processors[index]!;
      if (input.answerCardActions != null) parseLarkAnswerCardActions(input.answerCardActions);
      const updated = migrateLarkTriggerRules(
        LarkGroupMessageProcessorSchema.parse({
          ...LarkGroupMessageProcessorUpdateInputSchema.parse(input),
          replyMentionSender: input.replyMentionSender ?? current.replyMentionSender ?? true,
          answerCardActions:
            input.answerCardActions === undefined
              ? current.answerCardActions
              : input.answerCardActions,
          id,
          createdAt: current.createdAt,
          updatedAt: now,
        }),
      );
      assertCandidateListSingleProviderForWrite(updated.target?.models, current.target?.models);
      const processors = [...this.payload.processors];
      processors[index] = updated;
      await this.persist(processors);
      return cloneProcessor(updated);
    });
  }

  async setEnabled(
    id: string,
    enabled: boolean,
    now: string,
  ): Promise<LarkGroupMessageProcessor | null> {
    return await this.operations.run(async () => {
      const current = this.get(id);
      return current ? await this.update(id, { ...current, enabled }, now) : null;
    });
  }

  async delete(id: string): Promise<boolean> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const processors = this.payload.processors.filter((entry) => entry.id !== id);
      if (processors.length === this.payload.processors.length) return false;
      await this.persist(processors);
      return true;
    });
  }

  async deleteByBotId(botId: string): Promise<void> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const processors = this.payload.processors.filter((entry) => entry.botId !== botId);
      if (processors.length !== this.payload.processors.length) await this.persist(processors);
    });
  }

  private ensureLoaded(): void {
    this.operations.assertAvailable();
    if (!this.loaded)
      throw new Error(
        "LarkGroupMessageProcessorStore is not loaded; await LarkGroupMessageProcessorStore.open()",
      );
  }
  private async load(): Promise<void> {
    if (await pathExists(this.filePath)) {
      await ensurePrivateFileAsync(this.filePath);
      const stored = PayloadSchema.parse(
        JSON.parse(await readFile(this.filePath, "utf8")) as unknown,
      );
      const processors = stored.processors.map(migrateLarkTriggerRules);
      this.payload = { ...stored, processors };
      if (JSON.stringify(stored.processors) !== JSON.stringify(processors))
        await this.persist(processors);
    }
    this.loaded = true;
  }

  private async persist(processors: LarkGroupMessageProcessor[]): Promise<void> {
    const payload = PayloadSchema.parse({ version: STORE_VERSION, processors });
    await writePrivateFileAtomic(this.filePath, JSON.stringify(payload, null, 2));
    this.payload = payload;
    this.loaded = true;
  }
}
