import { z } from "zod";
import {
  ExperienceSubmissionSchema,
  ExperienceValuesSchema,
  SubmitExperienceCardSchema,
  type ExperienceApi,
  type ExperienceCard,
  type ExperienceValues,
} from "../../../protocol/src/personal-experience";

export interface LocalStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}
const DraftSchema = z.object({
  revision: z.number().int().positive(),
  values: ExperienceValuesSchema,
  pending: SubmitExperienceCardSchema.optional(),
  receipt: ExperienceSubmissionSchema.optional(),
});
export type CardDraft = z.infer<typeof DraftSchema>;
export class CardDraftStore {
  constructor(
    private readonly storage: LocalStorage,
    private readonly namespace: string,
  ) {
    if (!namespace) throw Error("STORAGE_NAMESPACE_REQUIRED");
  }
  private key(card: ExperienceCard) {
    return `persona-experience:${this.namespace}:card:${card.id}`;
  }
  async load(card: ExperienceCard): Promise<CardDraft> {
    const raw = await this.storage.getItem(this.key(card));
    const saved = raw ? DraftSchema.parse(JSON.parse(raw)) : undefined;
    if (saved && (saved.revision === card.revision || saved.pending)) return saved;
    return {
      revision: card.revision,
      values: card.submission?.values ?? card.values,
      receipt: card.submission,
    };
  }
  async setValues(card: ExperienceCard, values: ExperienceValues) {
    const draft = await this.load(card);
    if (draft.pending) throw Error("PENDING_SUBMISSION");
    if (draft.receipt) throw Error("ALREADY_SUBMITTED");
    await this.storage.setItem(
      this.key(card),
      JSON.stringify({ ...draft, values: ExperienceValuesSchema.parse(values) }),
    );
  }
  async discard(card: ExperienceCard) {
    await this.storage.removeItem(this.key(card));
  }
  async submit(card: ExperienceCard, api: ExperienceApi) {
    const draft = await this.load(card);
    if (draft.receipt) return draft.receipt;
    const pending = draft.pending ?? {
      cardId: card.id,
      expectedRevision: draft.revision,
      clientSubmitId: globalThis.crypto.randomUUID(),
      values: draft.values,
    };
    // Persist first: a lost response or remount must replay this exact request.
    await this.storage.setItem(this.key(card), JSON.stringify({ ...draft, pending }));
    const receipt = await api.submitCard(pending);
    await this.storage.setItem(
      this.key(card),
      JSON.stringify({ revision: draft.revision, values: receipt.values, receipt }),
    );
    return receipt;
  }
}
