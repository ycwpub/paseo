import type { ReactNode } from "react";
import type { ModelCandidate } from "@getpaseo/protocol/model-scenarios";
import { hasCustomModelCandidates, modelScenarioModels } from "./model-scenario-controls";

export function SingleModelFields({
  scenarioId,
  models,
  parameters,
  children,
}: {
  scenarioId?: string | null;
  models?: readonly ModelCandidate[] | null;
  parameters?: { value: { models?: readonly ModelCandidate[] | null } };
  children: ReactNode;
}) {
  return hasCustomModelCandidates(scenarioId, models ?? modelScenarioModels(parameters))
    ? null
    : children;
}
