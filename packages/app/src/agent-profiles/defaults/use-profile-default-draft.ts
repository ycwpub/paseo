import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAgentInputDraft, type AgentInputDraft } from "@/composer/draft/input-draft";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { resolveDraftKey } from "@/composer/draft/input-draft-core";
import { useProfileDefaultPreferences } from "./profile-default-store";
import { useProfileDefaultInitialValues } from "./use-profile-default-initial-values";

export interface ProfileDefaultAgentInputDraft extends AgentInputDraft {
  isProfileDefaultLoading: boolean;
}
function recordUserSelection<Args extends unknown[], Result>(
  callback: (...args: Args) => Result,
  record: () => void,
): (...args: Args) => Result {
  return (...args) => {
    record();
    return callback(...args);
  };
}
function useDraftDefaultEntry(draft: AgentInputDraft, selectionKey: string) {
  const entry = useRef<{ key: string; fresh: boolean | null; overridden: boolean }>({
    key: selectionKey,
    fresh: null,
    overridden: false,
  });
  if (entry.current.key !== selectionKey)
    entry.current = { key: selectionKey, fresh: null, overridden: false };
  if (entry.current.fresh === null && draft.isHydrated)
    entry.current.fresh =
      draft.textSource.getSnapshot().length === 0 && draft.attachments.length === 0;
  const [, changedSelection] = useState(0);
  const markUserSelection = useCallback(() => {
    entry.current.overridden = true;
    changedSelection((value) => value + 1);
  }, []);
  return { entry: entry.current, markUserSelection };
}
export function useProfileDefaultAgentInputDraft(
  input: Parameters<typeof useAgentInputDraft>[0],
): ProfileDefaultAgentInputDraft {
  const draft = useAgentInputDraft(input);
  const serverId = draft.composerState?.selectedServerId ?? input.composer?.initialServerId ?? null;
  const { preferences, isLoading: isPreferencesLoading } = useProfileDefaultPreferences();
  const { entries } = useProvidersSnapshot(serverId, { cwd: null });
  const selectionKey = `${serverId}:${resolveDraftKey({ draftKey: input.draftKey, selectedServerId: serverId })}`;
  const { entry, markUserSelection } = useDraftDefaultEntry(draft, selectionKey);
  const open = Boolean(input.composer && (input.composer.isVisible ?? true));
  const visible = open && entry.fresh === true && !entry.overridden;
  const seeded = useProfileDefaultInitialValues({
    serverId,
    selectionKey,
    isVisible: visible,
    initialValues: input.composer?.initialValues,
    preferences,
    isPreferencesLoading,
    entries,
  });
  const applied = useRef<typeof seeded.initialValues>(undefined);
  const [appliedValues, setAppliedValues] = useState<typeof seeded.initialValues>();
  const values = seeded.initialValues;
  const providerOptions = seeded.providerOptions;
  const apply = draft.composerState?.agentControls.onApplyAgentProfile;
  const baseLoading = draft.composerState?.isModelLoading ?? true;
  useEffect(() => {
    if (!visible || !providerOptions || !values?.provider) {
      applied.current = undefined;
      setAppliedValues(undefined);
      return;
    }
    if (!apply || baseLoading || seeded.isLoading || applied.current === values) return;
    applied.current = values;
    apply({
      provider: values.provider,
      modelId: values.model ?? "",
      modeId: values.modeId ?? "",
      thinkingOptionId: values.thinkingOptionId ?? "",
      options: input.composer?.initialProviderOptions ?? providerOptions,
      systemPrompt: values.systemPrompt ?? "",
    });
    setAppliedValues(values);
  }, [
    apply,
    baseLoading,
    providerOptions,
    input.composer?.initialProviderOptions,
    seeded.isLoading,
    values,
    visible,
  ]);
  const waiting =
    open &&
    (entry.fresh === null ||
      (visible &&
        (seeded.isLoading || (providerOptions !== undefined && values !== appliedValues))));
  return useMemo(() => {
    if (!draft.composerState) return { ...draft, isProfileDefaultLoading: false };
    const state = draft.composerState;
    const controls = state.agentControls;
    return {
      ...draft,
      isProfileDefaultLoading: waiting,
      composerState: {
        ...state,
        isModelLoading: state.isModelLoading || waiting,
        isAllModelsLoading: state.isAllModelsLoading || waiting,
        setProviderAndModelFromUser: recordUserSelection(
          state.setProviderAndModelFromUser,
          markUserSelection,
        ),
        setModelFromUser: recordUserSelection(state.setModelFromUser, markUserSelection),
        setModeFromUser: recordUserSelection(state.setModeFromUser, markUserSelection),
        setThinkingOptionFromUser: recordUserSelection(
          state.setThinkingOptionFromUser,
          markUserSelection,
        ),
        applyProfileFromUser: recordUserSelection(state.applyProfileFromUser, markUserSelection),
        agentControls: {
          ...controls,
          disabled: controls.disabled || waiting,
          isAllModelsLoading: controls.isAllModelsLoading || waiting,
          onApplyAgentProfile: recordUserSelection(controls.onApplyAgentProfile, markUserSelection),
          onSelectProviderAndModel: recordUserSelection(
            controls.onSelectProviderAndModel,
            markUserSelection,
          ),
          onSelectModel: recordUserSelection(controls.onSelectModel, markUserSelection),
          onSelectMode: recordUserSelection(controls.onSelectMode, markUserSelection),
          onSelectThinkingOption: recordUserSelection(
            controls.onSelectThinkingOption,
            markUserSelection,
          ),
        },
      },
    };
  }, [draft, markUserSelection, waiting]);
}
