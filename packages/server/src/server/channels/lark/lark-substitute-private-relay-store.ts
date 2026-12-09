import { StoreOperations, pathExists } from "../async-storage.js";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { ensurePrivateFileAsync, writePrivateFileAtomic } from "../../private-files.js";

const LARK_SUBSTITUTE_PRIVATE_RELAY_STORE_VERSION = 1;
const LarkSubstitutePrivateRelaySchema = z.object({
  modeId: z.string().min(1),
  botId: z.string().min(1),
  botAppId: z.string().min(1).optional(),
  authorizedUserOpenId: z.string().min(1),
  peerOpenId: z.string().min(1),
  chatId: z.string().min(1),
  name: z.string().min(1).optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type LarkSubstitutePrivateRelay = z.infer<typeof LarkSubstitutePrivateRelaySchema>;

const ForwardingIdentitySchema = z.object({
  botId: z.string().min(1),
  botAppId: z.string().min(1),
  authorizedUserOpenId: z.string().min(1),
  peerOpenId: z.string().min(1),
  sourceChatId: z.string().min(1),
  sourceMessageId: z.string().min(1),
});
export type LarkPrivateForwardingIdentity = z.infer<typeof ForwardingIdentitySchema>;

const ForwardingPayloadSchema = z.object({
  msgType: z.enum(["text", "post"]),
  content: z.string().min(1),
});
const ForwardingSchema = ForwardingIdentitySchema.extend({
  modeId: z.string().min(1),
  relayChatId: z.string().min(1),
  uuid: z.string().uuid(),
  payload: ForwardingPayloadSchema.optional(),
  messageId: z.string().min(1).nullable(),
  firstSendAttemptAt: z.number().nonnegative().nullable().default(null),
  sendMethod: z.enum(["sendMessage", "sendTextWithResult"]).nullable().default(null),
  delivered: z.boolean().default(false),
  uploadedImages: z
    .array(
      z.object({
        sourceKey: z.string().min(1),
        imageKey: z.string().min(1),
        sizeBytes: z.number().positive(),
      }),
    )
    .default([]),
});
export type LarkPrivateForwarding = z.infer<typeof ForwardingSchema>;

function matchesForwarding(
  entry: LarkPrivateForwarding,
  identity: LarkPrivateForwardingIdentity,
): boolean {
  return (
    entry.botId === identity.botId &&
    entry.botAppId === identity.botAppId &&
    entry.authorizedUserOpenId === identity.authorizedUserOpenId &&
    entry.peerOpenId === identity.peerOpenId &&
    entry.sourceChatId === identity.sourceChatId &&
    entry.sourceMessageId === identity.sourceMessageId
  );
}

const PayloadSchema = z.object({
  version: z.literal(LARK_SUBSTITUTE_PRIVATE_RELAY_STORE_VERSION),
  relays: z.array(LarkSubstitutePrivateRelaySchema),
  processedMessageIds: z.array(z.string()).default([]),
  forwardings: z.array(ForwardingSchema).default([]),
});
type Payload = z.infer<typeof PayloadSchema>;

const MAX_PROCESSED_MESSAGE_IDS = 2_000;
const MAX_DELIVERED_FORWARDINGS = 2_000;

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
    forwardings: [],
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

  getForwarding(identity: LarkPrivateForwardingIdentity): LarkPrivateForwarding | null {
    this.ensureLoaded();
    return structuredClone(
      this.payload.forwardings.find((entry) => matchesForwarding(entry, identity)) ?? null,
    );
  }

  async reserveForwarding(
    input: LarkPrivateForwardingIdentity & { modeId: string; relayChatId: string },
  ): Promise<LarkPrivateForwarding> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const existing = this.getForwarding(input);
      if (existing) return existing;
      const entry = ForwardingSchema.parse({ ...input, uuid: randomUUID(), messageId: null });
      await this.persist({ ...this.payload, forwardings: [...this.payload.forwardings, entry] });
      return structuredClone(entry);
    });
  }

  async saveForwardingPayload(
    identity: LarkPrivateForwardingIdentity,
    payload: z.infer<typeof ForwardingPayloadSchema>,
  ): Promise<LarkPrivateForwarding> {
    return await this.updateForwarding(identity, (entry) => {
      if (
        entry.payload &&
        (entry.payload.msgType !== payload.msgType || entry.payload.content !== payload.content)
      ) {
        throw new Error("Cannot change a private forwarding payload under the same UUID");
      }
      return { ...entry, payload };
    });
  }

  async completeForwarding(
    identity: LarkPrivateForwardingIdentity,
    messageId: string,
  ): Promise<LarkPrivateForwarding> {
    return await this.updateForwarding(identity, (entry) => {
      if (entry.messageId && entry.messageId !== messageId) {
        throw new Error("Cannot change a completed private forwarding message ID");
      }
      return { ...entry, messageId };
    });
  }

  async markForwardingSubmitted(
    identity: LarkPrivateForwardingIdentity,
    firstSendAttemptAt: number,
    sendMethod: NonNullable<LarkPrivateForwarding["sendMethod"]> = "sendMessage",
  ): Promise<LarkPrivateForwarding> {
    return await this.updateForwarding(identity, (entry) => ({
      ...entry,
      firstSendAttemptAt: entry.firstSendAttemptAt ?? firstSendAttemptAt,
      sendMethod: entry.sendMethod ?? sendMethod,
    }));
  }

  async markForwardingDelivered(identity: LarkPrivateForwardingIdentity): Promise<void> {
    await this.updateForwarding(identity, (entry) => {
      if (!entry.messageId)
        throw new Error("Cannot mark an uncertain private forwarding delivered");
      return { ...entry, delivered: true };
    });
  }

  async saveUploadedImage(
    identity: LarkPrivateForwardingIdentity,
    image: LarkPrivateForwarding["uploadedImages"][number],
  ): Promise<LarkPrivateForwarding> {
    return await this.updateForwarding(identity, (entry) => {
      const existing = entry.uploadedImages.find((value) => value.sourceKey === image.sourceKey);
      if (existing && existing.imageKey !== image.imageKey) {
        throw new Error("Cannot change an uploaded private source image key");
      }
      return {
        ...entry,
        uploadedImages: existing ? entry.uploadedImages : [...entry.uploadedImages, image],
      };
    });
  }

  async removeForwarding(identity: LarkPrivateForwardingIdentity): Promise<void> {
    await this.operations.run(async () => {
      this.ensureLoaded();
      await this.persist({
        ...this.payload,
        forwardings: this.payload.forwardings.filter(
          (entry) => !matchesForwarding(entry, identity),
        ),
      });
    });
  }

  private async updateForwarding(
    identity: LarkPrivateForwardingIdentity,
    update: (entry: LarkPrivateForwarding) => LarkPrivateForwarding,
  ): Promise<LarkPrivateForwarding> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const existing = this.getForwarding(identity);
      if (!existing) throw new Error("Private forwarding has not been reserved");
      const entry = ForwardingSchema.parse(update(existing));
      await this.persist({
        ...this.payload,
        forwardings: [
          ...this.payload.forwardings.filter((value) => !matchesForwarding(value, identity)),
          entry,
        ],
      });
      return structuredClone(entry);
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
      const forwardings = this.payload.forwardings.filter((entry) => entry.modeId !== modeId);
      if (
        relays.length !== this.payload.relays.length ||
        forwardings.length !== this.payload.forwardings.length
      ) {
        await this.persist({ ...this.payload, relays, forwardings });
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
    const retained = new Set(
      payload.forwardings
        .filter((entry) => entry.delivered)
        .slice(-MAX_DELIVERED_FORWARDINGS)
        .map((entry) => entry.uuid),
    );
    const parsed = PayloadSchema.parse({
      ...payload,
      forwardings: payload.forwardings.filter(
        (entry) => !entry.delivered || retained.has(entry.uuid),
      ),
    });
    await writePrivateFileAtomic(this.filePath, JSON.stringify(parsed, null, 2));
    this.payload = parsed;
    this.loaded = true;
  }
}
