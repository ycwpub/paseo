import type { UseAgentFormStateResult } from "@/hooks/use-agent-form-state";

/** Reject a removed model before New Task consumes its draft or creates a workspace. */
export function hasCurrentModel(
  state: Pick<UseAgentFormStateResult, "allProviderEntries" | "selectedProvider"> & {
    effectiveModelId: string;
  },
): boolean {
  if (!state.allProviderEntries) return true;
  const entry = state.allProviderEntries.find(
    (candidate) => candidate.provider === state.selectedProvider,
  );
  const ordinaryDefault =
    entry?.models?.length === 0 &&
    state.effectiveModelId === "" &&
    !entry.provider.startsWith("ark-");
  return Boolean(
    entry?.status === "ready" &&
    (ordinaryDefault || entry.models?.some((model) => model.id === state.effectiveModelId)),
  );
}
