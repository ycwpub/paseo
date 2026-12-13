import type {
  PaseoMemoryDetail,
  PaseoMemoryScope,
  PaseoMemoryState,
  PaseoMemoryUpdateInput,
} from "@getpaseo/protocol/messages";
import type { ArchiveLearningProposal } from "@getpaseo/protocol/knowledge-archive";
import { ArchiveError } from "./archive-access.js";
import { digest } from "./archive-artifacts.js";

export interface ExistingMemoryPort {
  getState(): Promise<PaseoMemoryState>;
  update(input: PaseoMemoryUpdateInput): Promise<PaseoMemoryState>;
}
export interface LearningMemoryPlan {
  marker: string;
  fingerprint: string;
  scope: PaseoMemoryScope;
  activeUserId: string | null;
}
export interface LearningMemoryReceipt {
  memoryId: string;
}
export interface LearningMemoryAdapter {
  prepare(proposal: ArchiveLearningProposal): Promise<LearningMemoryPlan>;
  apply(
    proposal: ArchiveLearningProposal,
    plan: LearningMemoryPlan,
    receipt?: LearningMemoryReceipt | null,
  ): Promise<LearningMemoryReceipt>;
  revoke(
    ownerId: string,
    plan: LearningMemoryPlan,
    receipt: LearningMemoryReceipt | null,
  ): Promise<void>;
}
function fingerprint(
  detail: Pick<
    PaseoMemoryDetail,
    "title" | "category" | "content" | "keywords" | "scopes" | "scope" | "status"
  >,
): string {
  return digest(
    JSON.stringify([
      detail.title,
      detail.category,
      detail.content,
      [...detail.keywords].sort(),
      detail.scopes ?? [detail.scope],
      detail.status ?? "active",
    ]),
  );
}
function desired(proposal: ArchiveLearningProposal, scope: PaseoMemoryScope, marker: string) {
  if (!proposal.memory) throw new ArchiveError("conflict", "Proposal was forgotten");
  return {
    ...proposal.memory,
    content: proposal.memory.content.replace(/\r\n?/g, "\n").trim(),
    title: `${proposal.memory.title.trim()} [${marker}]`,
    keywords: [...new Set([...proposal.memory.keywords, marker])],
    scopes: [scope],
    status: "active" as const,
  };
}
// The resolver must return an owner-bound existing service, never an unfiltered shared catalog.
export function createExistingMemoryAdapter(
  resolve: (ownerId: string) => Promise<ExistingMemoryPort>,
): LearningMemoryAdapter {
  let queue: Promise<unknown> = Promise.resolve();
  function exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = queue.then(operation);
    queue = result.catch(() => {});
    return result;
  }
  function check(detail: PaseoMemoryDetail, plan: LearningMemoryPlan): void {
    if (!detail.keywords.includes(plan.marker) || fingerprint(detail) !== plan.fingerprint)
      throw new ArchiveError(
        "conflict",
        "Learning memory was edited; refusing to overwrite or delete it",
      );
  }
  function checkUser(state: PaseoMemoryState, plan: LearningMemoryPlan): void {
    if (plan.activeUserId !== (state.activeUserId ?? null))
      throw new ArchiveError("forbidden", "Active memory user changed");
  }
  return {
    prepare: (proposal) =>
      exclusive(async () => {
        const state = await (await resolve(proposal.ownerId)).getState();
        const scope: PaseoMemoryScope =
          proposal.scope.type === "owner"
            ? { type: "global", id: state.activeUserId ?? "default" }
            : proposal.scope;
        const marker = `learning-${proposal.id}`;
        return {
          marker,
          scope,
          activeUserId: state.activeUserId ?? null,
          fingerprint: fingerprint(desired(proposal, scope, marker)),
        };
      }),
    apply: (proposal, plan, receipt) =>
      exclusive(async () => {
        const port = await resolve(proposal.ownerId);
        let state = await port.getState();
        checkUser(state, plan);
        const input = desired(proposal, plan.scope, plan.marker);
        if (fingerprint(input) !== plan.fingerprint)
          throw new ArchiveError("conflict", "Learning plan changed");
        const matches = state.details.filter(
          (detail) => detail.keywords.includes(plan.marker) || detail.id === receipt?.memoryId,
        );
        if (matches.length > 1)
          throw new ArchiveError("conflict", "Duplicate learning memory contribution");
        let detail: PaseoMemoryDetail | undefined = matches[0];
        if (!detail) {
          if (receipt)
            throw new ArchiveError(
              "conflict",
              "Learning memory was removed; refusing to recreate it",
            );
          if (state.details.some((d) => d.title === input.title))
            throw new ArchiveError("conflict", "Learning memory title collision");
          state = await port.update({ createDetails: [input] });
          detail = state.details.find((d) => d.keywords.includes(plan.marker));
        }
        if (!detail)
          throw new ArchiveError("conflict", "Memory service did not retain learning contribution");
        check(detail, plan);
        return { memoryId: detail.id };
      }),
    revoke: (ownerId, plan, receipt) =>
      exclusive(async () => {
        const port = await resolve(ownerId);
        const state = await port.getState();
        checkUser(state, plan);
        const matches = state.details.filter(
          (d) => d.keywords.includes(plan.marker) || d.id === receipt?.memoryId,
        );
        if (matches.length > 1)
          throw new ArchiveError("conflict", "Duplicate learning memory contribution");
        const detail = matches[0];
        if (!detail) return;
        check(detail, plan);
        await port.update({ deleteDetailIds: [detail.id] });
      }),
  };
}
