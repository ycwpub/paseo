import { useCallback } from "react";
import { Text } from "react-native";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { Button } from "@/components/ui/button";
import type { ModelScenarioReference } from "@getpaseo/protocol/model-scenarios";
import { settingsStyles } from "@/styles/settings";
import { useModelScenarioReferences } from "./use-model-scenario-references";
import {
  MODEL_SCENARIO_REFERENCE_LABELS,
  openModelScenarioReference,
} from "./model-scenario-route";

function ReferenceRow({ serverId, item }: { serverId: string; item: ModelScenarioReference }) {
  const edit = useCallback(() => openModelScenarioReference(serverId, item), [serverId, item]);
  return (
    <SettingsRow
      label={item.name}
      hint={`${MODEL_SCENARIO_REFERENCE_LABELS[item.kind]} · ${item.enabled ? "已启用" : "已停用"}`}
    >
      <Button size="sm" variant="secondary" onPress={edit}>
        编辑
      </Button>
    </SettingsRow>
  );
}
export function ModelScenarioReferences({
  serverId,
  scenarioId,
}: {
  serverId: string;
  scenarioId: string;
}) {
  const associations = useModelScenarioReferences(serverId);
  const references = associations.references.filter((item) => item.scenarioId === scenarioId);
  return (
    <SettingsSection
      title={`关联任务（${references.filter((item) => item.kind !== "bot").length}）`}
      info="包含停用任务。继承机器人配置的指令任务按机器人当前场景统计；下方也显示直接引用场景的机器人。"
      testID="model-scenario-references"
    >
      <SettingsCard>
        {references.map((item) => (
          <ReferenceRow key={`${item.kind}:${item.id}`} serverId={serverId} item={item} />
        ))}
        {!references.length ? (
          <SettingsRow label={associations.ready ? "暂无关联任务" : "加载关联任务…"} />
        ) : null}
      </SettingsCard>
      {associations.error ? (
        <Text style={settingsStyles.rowError}>{associations.error.message}</Text>
      ) : null}
      {references.length ? (
        <Text style={settingsStyles.rowHint}>删除前请先更换以上配置的模型场景。</Text>
      ) : null}
    </SettingsSection>
  );
}
