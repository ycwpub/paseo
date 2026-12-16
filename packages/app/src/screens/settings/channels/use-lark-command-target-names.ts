import { orderedModelCandidates, type ModelScenario } from "@getpaseo/protocol/model-scenarios";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import type { LarkCommandConfigCreateInput } from "@getpaseo/protocol/channel/lark/command-types";
import { useAssistants } from "@/hooks/use-assistants";
import { useTeams } from "@/hooks/use-teams";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useModelScenario } from "@/model-scenarios/model-scenario-field";
import { larkCommandTargetLabel } from "./lark-command-form";

type Target = LarkCommandConfigCreateInput["target"];
interface NamedEntry {
  id: string;
  name: string;
}

function targetName(
  target: Target | null | undefined,
  assistants: NamedEntry[],
  teams: NamedEntry[],
) {
  if (!target) return "未配置";
  const fallback = larkCommandTargetLabel(target);
  if (target.kind === "assistant") {
    const name = assistants.find((item) => item.id === target.assistantId)?.name.trim();
    return name ? `助手 · ${name}` : fallback;
  }
  if (target.kind === "team") {
    const name = teams.find((item) => item.id === target.teamId)?.name.trim();
    return name ? `团队 · ${name}` : fallback;
  }
  return fallback;
}

function modelNames(
  target: Target | null | undefined,
  scene: ModelScenario | null,
  entries?: ProviderSnapshotEntry[],
) {
  const candidate = orderedModelCandidates(scene ?? target ?? {})[0];
  const provider = candidate?.provider ?? target?.provider;
  const model = candidate?.model ?? target?.model;
  const entry = entries?.find((item) => item.provider === provider);
  return {
    provider: entry?.label?.trim() || provider || "默认",
    model:
      entry?.models?.find((item) => item.id === model)?.label?.trim() ||
      model ||
      "默认（沿用助手/团队或 Provider）",
  };
}

export function useLarkCommandTargetNames(serverId: string, target?: Target | null) {
  const { assistants } = useAssistants(serverId, { enabled: target?.kind === "assistant" });
  const { teams } = useTeams(serverId, { enabled: target?.kind === "team" });
  const { entries } = useProvidersSnapshot(serverId, {
    cwd: target?.cwd ?? null,
    enabled: Boolean(target),
  });
  const scene = useModelScenario(serverId, target?.modelScenarioId);
  return {
    target: targetName(target, assistants, teams),
    ...modelNames(target, scene, entries),
  };
}
