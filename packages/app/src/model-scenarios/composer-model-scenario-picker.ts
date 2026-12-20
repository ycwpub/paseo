import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { ModelScenario } from "@getpaseo/protocol/model-scenarios";
import type { AgentProfilePickerRow } from "@/agent-profiles";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useHostFeature } from "@/runtime/host-features";
import { buildModelScenarioPickerRows } from "./model-scenario-picker-model";

export {
  buildModelScenarioPickerRows,
  isModelScenarioPickerRowId,
  MODEL_SCENARIO_PICKER_ROW_PREFIX,
  modelScenarioIdFromPickerRowId,
  modelScenarioPickerRowId,
  resolveModelScenarioToPickerProfile,
  type MaterializedModelScenarioProfile,
  type ModelScenarioPickerRow,
} from "./model-scenario-picker-model";

export function useComposerModelScenarioPicker(input: {
  serverId: string | null;
  availableProviders: readonly string[];
}): { rows: AgentProfilePickerRow[]; scenarios: readonly ModelScenario[] } {
  const { serverId, availableProviders } = input;
  const { t } = useTranslation();
  const supported = useHostFeature(serverId, "modelScenarios");
  const { config } = useDaemonConfig(serverId);
  const scenarios = useMemo(
    () => (supported ? (config?.modelScenarios ?? []) : []),
    [config?.modelScenarios, supported],
  );
  const rows = useMemo<AgentProfilePickerRow[]>(
    () => buildModelScenarioPickerRows({ scenarios, availableProviders, t }),
    [availableProviders, scenarios, t],
  );
  return useMemo(() => ({ rows, scenarios }), [rows, scenarios]);
}
