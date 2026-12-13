import {
  ExperienceCardSchema,
  SubmitExperienceCardSchema,
  type ExperienceApi,
  type ExperienceCard,
  type ExperienceSubmission,
} from "../../../protocol/src/personal-experience";
import type { LocalStorage } from "./drafts";

const key = "persona-experience:isolated-demo:v1";
const initial: ExperienceCard[] = [
  {
    id: "demo-plan",
    conversationId: "demo-main",
    revision: 1,
    createdAt: 0,
    updatedAt: 0,
    title: "Plan a quiet afternoon",
    kind: "form",
    fields: [
      {
        id: "activity",
        label: "Activity",
        required: true,
        kind: "choice",
        options: ["Read", "Walk"],
      },
    ],
    values: {},
  },
  {
    id: "demo-progress",
    conversationId: "demo-main",
    revision: 1,
    createdAt: 0,
    updatedAt: 0,
    title: "Local progress preview",
    kind: "live",
    values: { state: "ready", progress: 75 },
  },
  {
    id: "demo-html",
    conversationId: "demo-main",
    revision: 1,
    createdAt: 0,
    updatedAt: 0,
    title: "HTML preview",
    kind: "html",
    htmlTier: "static",
    html: "<h2>Afternoon plan</h2><p>This local preview cannot send messages.</p>",
    values: {},
  },
];
const blocked = async (): Promise<never> => {
  throw Error("DEMO_READ_ONLY");
};
function fingerprint(input: { expectedRevision: number; values: Record<string, unknown> }) {
  return JSON.stringify([
    input.expectedRevision,
    Object.entries(input.values).sort(([a], [b]) => a.localeCompare(b)),
  ]);
}

// No network client, live transport, service, gateway or owner session can enter this factory.
export async function createOfflineDemoApi(storage: LocalStorage): Promise<ExperienceApi> {
  const saved = await storage.getItem(key);
  let cards = saved
    ? ExperienceCardSchema.array().max(3).parse(JSON.parse(saved))
    : structuredClone(initial);
  let queue = Promise.resolve();
  return {
    info: () => ({
      mode: "demo",
      canSend: false,
      label: "ISOLATED DEMO - no daemon, no external messages",
    }),
    listCards: async (conversationId) =>
      structuredClone(cards.filter((card) => card.conversationId === conversationId)),
    submitCard: (raw) => {
      const task = queue.then(async () => {
        const input = SubmitExperienceCardSchema.parse(raw);
        const index = cards.findIndex((card) => card.id === input.cardId);
        const card = cards[index];
        if (!card) throw Error("NOT_FOUND");
        if (card.submission) {
          if (card.submission.clientSubmitId !== input.clientSubmitId)
            throw Error("ALREADY_SUBMITTED");
          if (fingerprint(card.submission) !== fingerprint(input))
            throw Error("IDEMPOTENCY_CONFLICT");
          return structuredClone(card.submission);
        }
        if (card.kind !== "form") throw Error("INVALID_CARD_KIND");
        if (input.expectedRevision !== card.revision) throw Error("REVISION_CONFLICT");
        if (
          Object.keys(input.values).length !== 1 ||
          !["Read", "Walk"].includes(String(input.values.activity))
        )
          throw Error("INVALID_VALUES");
        const receipt: ExperienceSubmission = {
          ...input,
          id: globalThis.crypto.randomUUID(),
          delivery: "local_only",
          createdAt: Date.now(),
        };
        const next = structuredClone(cards);
        next[index] = { ...card, submission: receipt, values: input.values };
        // The serialized callback performs a storage write, not a UI callback.
        // oxlint-disable-next-line promise/no-callback-in-promise
        await storage.setItem(key, JSON.stringify(next));
        cards = next;
        return structuredClone(receipt);
      });
      queue = task.then(
        () => undefined,
        () => undefined,
      );
      return task;
    },
    send: blocked,
    listReviews: async () => [],
    getReview: blocked,
    createReview: blocked,
    createInvite: blocked,
    revokeReview: blocked,
    revokeInvite: blocked,
    resolveComment: blocked,
  };
}
