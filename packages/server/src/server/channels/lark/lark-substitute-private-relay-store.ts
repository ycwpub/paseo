import { StoreOperations, pathExists } from "../async-storage.js";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { ensurePrivateFileAsync, writePrivateFileAtomic } from "../../private-files.js";

const LARK_SUBSTITUTE_PRIVATE_RELAY_STORE_VERSION = 1;
const LarkSubstitutePrivateRelaySchema = z.object({
  modeId: z.string().min(1),
  botId: z.string().min(1),
  authorizedUserOpenId: z.string().min(1),
  peerOpenId: z.string().min(1),
  chatId: z.string().min(1),
  name: z.string().min(1).optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type LarkSubstitutePrivateRelay = z.infer<typeof LarkSubstitutePrivateRelaySchema>;

const PayloadSchema = z.object({
  version: z.literal(LARK_SUBSTITUTE_PRIVATE_RELAY_STORE_VERSION),
  relays: z.array(LarkSubstitutePrivateRelaySchema),
  processedMessageIds: z.array(z.string()).default([]),
});
type Payload = z.infer<typeof PayloadSchema>;

const MAX_PROCESSED_MESSAGE_IDS = 2_000;

export class LarkSubstitutePrivateRelayStore {
  async initialize(): Promise<void> {
    return await this.operations.run(async () => {
      if (!this.loaded) await this.load();
    });
  }

  private readonly operations = new StoreOperations();
  static async open(paseoHome: string): Promise<LarkSubstitutePrivateRelayStore> {
    const store = new LarkSubstitutePrivateRelayStore(paseoHome);
    await store.initialize();
    return store;
  }

  private readonly filePath: string;
  private loaded = false;
  private payload: Payload = {
    version: LARK_SUBSTITUTE_PRIVATE_RELAY_STORE_VERSION,
    relays: [],
    processedMessageIds: [],
  };

  constructor(paseoHome: string) {
    this.filePath = path.join(paseoHome, "channels", "lark-substitute-private-relays.json");
  }

  get(modeId: string, peerOpenId: string): LarkSubstitutePrivateRelay | null {
    this.ensureLoaded();
    return (
      this.payload.relays.find(
        (relay) => relay.modeId === modeId && relay.peerOpenId === peerOpenId,
      ) ?? null
    );
  }

  async upsert(relay: LarkSubstitutePrivateRelay): Promise<void> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const relays = this.payload.relays.filter(
        (entry) => !(entry.modeId === relay.modeId && entry.peerOpenId === relay.peerOpenId),
      );
      relays.push(LarkSubstitutePrivateRelaySchema.parse(relay));
      await this.persist({ ...this.payload, relays });
    });
  }

  async remove(modeId: string, peerOpenId: string): Promise<void> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      await this.persist({
        ...this.payload,
        relays: this.payload.relays.filter(
          (entry) => !(entry.modeId === modeId && entry.peerOpenId === peerOpenId),
        ),
      });
    });
  }

  hasProcessed(messageId: string): boolean {
    this.ensureLoaded();
    return this.payload.processedMessageIds.includes(messageId);
  }

  async markProcessed(messageId: string): Promise<void> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      if (this.payload.processedMessageIds.includes(messageId)) return;
      await this.persist({
        ...this.payload,
        processedMessageIds: [...this.payload.processedMessageIds, messageId].slice(
          -MAX_PROCESSED_MESSAGE_IDS,
        ),
      });
    });
  }

  async deleteMode(modeId: string): Promise<void> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const relays = this.payload.relays.filter((entry) => entry.modeId !== modeId);
      if (relays.length !== this.payload.relays.length) {
        await this.persist({ ...this.payload, relays });
      }
    });
  }

  private ensureLoaded(): void {
    this.operations.assertAvailable();
    if (!this.loaded)
      throw new Error(
        "LarkSubstitutePrivateRelayStore is not loaded; await LarkSubstitutePrivateRelayStore.open()",
      );
  }
  private async load(): Promise<void> {
    if (await pathExists(this.filePath)) {
      await ensurePrivateFileAsync(this.filePath);
      this.payload = PayloadSchema.parse(
        JSON.parse(await readFile(this.filePath, "utf8")) as unknown,
      );
    }
    this.loaded = true;
  }

  private async persist(payload: Payload): Promise<void> {
    const parsed = PayloadSchema.parse(payload);
    await writePrivateFileAtomic(this.filePath, JSON.stringify(parsed, null, 2));
    this.payload = parsed;
    this.loaded = true;
  }
}
