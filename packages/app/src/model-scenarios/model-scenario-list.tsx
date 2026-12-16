import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useHostFeature } from "@/runtime/host-features";
import {
  assertModelScenarioRemoval,
  orderedModelCandidates,
  type ModelScenario,
  type ModelScenarioReference,
} from "@getpaseo/protocol/model-scenarios";
import { useModelScenarioReferences } from "./use-model-scenario-references";
import { openModelScenario } from "./model-scenario-route";
import { settingsStyles } from "@/styles/settings";

const actionsStyle = { flexDirection: "row" as const, gap: 8 };
function ScenarioRow({
  serverId,
  item,
  references,
  ready,
  busy,
  onRemove,
}: {
  serverId: string;
  item: ModelScenario;
  references: readonly ModelScenarioReference[];
  ready: boolean;
  busy: boolean;
  onRemove: (item: ModelScenario) => Promise<void>;
}) {
  const associated = references.filter((reference) => reference.scenarioId === item.id);
  const edit = useCallback(() => openModelScenario(serverId, item.id), [serverId, item.id]);
  const remove = useCallback(() => {
    void onRemove(item);
  }, [onRemove, item]);
  return (
    <SettingsRow
      label={item.name}
      hint={`${orderedModelCandidates(item)
        .map(
          (candidate) =>
            `${candidate.provider} · ${candidate.model}（优先级 ${candidate.priority}）`,
        )
        .join(
          " → ",
        )} · 智能等级 ${item.thinkingOptionId ?? "默认"} · ${ready ? `${associated.filter((reference) => reference.kind !== "bot").length} 个关联任务` : "关联任务加载中"}`}
    >
      <View style={actionsStyle}>
        <Button variant="secondary" size="sm" onPress={edit}>
          编辑
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={busy || !ready || associated.length > 0}
          onPress={remove}
        >
          删除
        </Button>
      </View>
    </SettingsRow>
  );
}

export function ModelScenarioList({ serverId }: { serverId: string }) {
  const { config, isLoading, patchConfig } = useDaemonConfig(serverId);
  const supported = useHostFeature(serverId, "modelScenarios");
  const associations = useModelScenarioReferences(serverId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scenarios = useMemo(() => config?.modelScenarios ?? [], [config?.modelScenarios]);
  const remove = useCallback(
    async (item: ModelScenario) => {
      if (!associations.ready || busy) return;
      setBusy(true);
      setError(null);
      try {
        const result = await associations.refresh();
        if (result.error || !result.data) throw result.error ?? new Error("关联任务读取失败");
        const next = scenarios.filter((scenario) => scenario.id !== item.id);
        assertModelScenarioRemoval(scenarios, next, result.data);
        await patchConfig({ modelScenarios: next });
      } catch (e) {
        setError(e instanceof Error ? e.message : "删除失败");
      } finally {
        setBusy(false);
      }
    },
    [associations, busy, patchConfig, scenarios],
  );
  const create = useCallback(() => openModelScenario(serverId), [serverId]);
  const trailing = useMemo(
    () => (
      <Button variant="secondary" size="sm" onPress={create} disabled={!supported || isLoading}>
        新建
      </Button>
    ),
    [create, supported, isLoading],
  );
  let content: ReactNode;
  if (!supported) content = <SettingsRow label="升级主机后可使用模型场景" />;
  else if (!scenarios.length)
    content = <SettingsRow label={isLoading ? "加载中…" : "暂无模型场景"} />;
  else
    content = scenarios.map((item) => (
      <ScenarioRow
        key={item.id}
        serverId={serverId}
        item={item}
        references={associations.references}
        ready={associations.ready}
        busy={busy}
        onRemove={remove}
      />
    ));
  return (
    <SettingsSection
      title="模型场景"
      testID="model-scenarios-list"
      info="集中管理任务使用的提供方、模型和智能等级。修改场景后，关联任务在下次执行或重试时使用最新参数。"
      trailing={trailing}
    >
      <SettingsCard>{content}</SettingsCard>
      {error || associations.error ? (
        <Text style={settingsStyles.rowError}>{error ?? associations.error?.message}</Text>
      ) : null}
    </SettingsSection>
  );
}
