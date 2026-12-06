import { useMemo, useRef } from "react";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import type { FormInitialValues } from "@/provider-selection/resolve-agent-form";
import type { ProfileDefaultPreferences } from "./profile-default-preferences";
import { useAgentProfiles } from "../internal/use-agent-profiles";
import { materializeAgentProfile } from "../internal/materialize-profile";
import { resolveProfileDefault } from "./profile-defaults";

function hasExplicitProfileSelection(values: FormInitialValues | undefined): boolean {
  return (
    values?.provider != null ||
    values?.model != null ||
    values?.modeId != null ||
    values?.thinkingOptionId != null ||
    values?.systemPrompt != null
  );
}

export function useProfileDefaultInitialValues(input: {
  serverId: string | null;
  selectionKey?: string;
  isVisible: boolean;
  initialValues?: FormInitialValues;
  preferences: ProfileDefaultPreferences;
  isPreferencesLoading: boolean;
  entries?: ProviderSnapshotEntry[];
}) {
  const { profiles, isSupported } = useAgentProfiles(input.serverId);
  const seeded = useRef<{
    serverId: string;
    selectionKey?: string;
    values: FormInitialValues;
    providerOptions: Record<string, unknown>;
  } | null>(null);
  if (
    !input.isVisible ||
    seeded.current?.serverId !== input.serverId ||
    seeded.current?.selectionKey !== input.selectionKey
  )
    seeded.current = null;
  const explicit = input.initialValues;
  const hasExplicitSelection = hasExplicitProfileSelection(explicit);
  const shouldSeed = input.isVisible && isSupported && !hasExplicitSelection;
  const isLoading =
    shouldSeed &&
    !seeded.current &&
    (input.isPreferencesLoading ||
      profiles === null ||
      input.entries === undefined ||
      input.entries.some((entry) => entry.status === "loading"));
  return useMemo(() => {
    if (!shouldSeed)
      return { initialValues: explicit, isLoading: false, providerOptions: undefined };
    if (
      !seeded.current &&
      input.serverId &&
      !isLoading &&
      profiles &&
      input.entries !== undefined &&
      !input.entries.some((entry) => entry.status === "loading")
    ) {
      const available = input.entries
        .filter((entry) => entry.status === "ready")
        .map((entry) => entry.provider);
      const profile = resolveProfileDefault(input.preferences, input.serverId, profiles, available);
      if (profile) {
        const resolved = materializeAgentProfile(profile);
        seeded.current = {
          serverId: input.serverId,
          selectionKey: input.selectionKey,
          values: {
            ...explicit,
            provider: resolved.provider,
            model: resolved.modelId || undefined,
            modeId: resolved.modeId || undefined,
            thinkingOptionId: resolved.thinkingOptionId || undefined,
            systemPrompt: resolved.systemPrompt || undefined,
          },
          providerOptions: resolved.options,
        };
      }
    }
    return {
      initialValues: seeded.current?.values ?? explicit,
      isLoading,
      providerOptions: seeded.current?.providerOptions,
    };
  }, [
    explicit,
    input.entries,
    input.preferences,
    input.serverId,
    input.selectionKey,
    isLoading,
    profiles,
    shouldSeed,
  ]);
}
