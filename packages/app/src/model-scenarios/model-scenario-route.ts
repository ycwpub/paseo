import { router, type Href } from "expo-router";
import type { ModelScenarioReference } from "@getpaseo/protocol/model-scenarios";

export function openModelScenario(serverId: string, scenarioId = "new") {
  router.push(
    `/settings/hosts/${encodeURIComponent(serverId)}/model-scenarios/${encodeURIComponent(scenarioId)}` as Href,
  );
}
export function openModelScenarioReference(serverId: string, reference: ModelScenarioReference) {
  if (reference.kind === "scenario") return openModelScenario(serverId, reference.id);
  if (reference.kind === "schedule") {
    router.push({
      pathname: "/schedules",
      params: { scheduleServerId: serverId, scheduleId: reference.id },
    });
    return;
  }
  router.push({
    pathname: "/settings/hosts/[serverId]/channels",
    params: { serverId, scenarioReferenceKind: reference.kind, scenarioReferenceId: reference.id },
  });
}
export const MODEL_SCENARIO_REFERENCE_LABELS = {
  bot: "机器人",
  command: "指令任务",
  processor: "群消息处理",
  mode: "替身任务",
  scenario: "模型场景",
  schedule: "定时任务",
};
