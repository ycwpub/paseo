/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Agent controls and model suggestion chips bind to the current card draft. */
import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { SettingsCard } from "@/components/settings";
import { Button } from "@/components/ui/button";
import type { AggregatorAgent, ModelAggregatorStatus } from "@getpaseo/protocol/model-aggregator";
import { ChoiceButton, TextField } from "./model-aggregator-controls";
import { useAggregatorStyles } from "./model-aggregator-host";

const AGENT_OPTIONS: Array<{
  id: AggregatorAgent;
  label: string;
  description: string;
  defaultConfigHint: string;
}> = [
  {
    id: "codex",
    label: "Codex",
    description: "写入独立 profile 或替换 ~/.codex/config.toml，并生成模型目录。",
    defaultConfigHint: "~/.codex/config.toml",
  },
  {
    id: "claude",
    label: "Claude Code",
    description: "生成独立 Claude 配置或替换现有配置，自动备份原文件。",
    defaultConfigHint: "~/.claude/settings.json",
  },
  {
    id: "traecli",
    label: "TRAE CLI",
    description: "为 TRAE CLI 生成聚合代理模型源配置。",
    defaultConfigHint: "默认 TRAE CLI 配置目录",
  },
  {
    id: "opencode",
    label: "OpenCode",
    description: "为 OpenCode 生成聚合代理模型提供方配置。",
    defaultConfigHint: "~/.config/opencode/opencode.json",
  },
];

export interface AggregatorAgentCardProps {
  models: ModelAggregatorStatus["models"];
  result: ModelAggregatorStatus["agentProfile"];
  busy: boolean;
  /** Prefer models exposed by a specific target, e.g. on a target detail page. */
  preferredTargetId?: string;
  onWrite: (
    agent: AggregatorAgent,
    mode: "profile" | "replace",
    configPath: string,
    model: string,
  ) => void;
}

// oxlint-disable-next-line complexity -- The card coordinates agent selection, profile mode, model suggestions, advanced path, and result rendering.
export function AggregatorAgentCard({
  models,
  result,
  busy,
  preferredTargetId,
  onWrite,
}: AggregatorAgentCardProps) {
  const styles = useAggregatorStyles();
  const [agent, setAgent] = useState<AggregatorAgent>("codex");
  const [mode, setMode] = useState<"profile" | "replace">("profile");
  const [configPath, setConfigPath] = useState("");
  const [model, setModel] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);

  const selected = AGENT_OPTIONS.find((option) => option.id === agent) ?? AGENT_OPTIONS[0]!;
  const modelEntries = useMemo(() => {
    const list = models ?? [];
    if (!preferredTargetId) return list;
    const preferred = list.filter((item) => {
      const raw = item as { target_id?: string; targetId?: string };
      return (raw.targetId ?? raw.target_id) === preferredTargetId;
    });
    return preferred.length > 0 ? preferred : list;
  }, [models, preferredTargetId]);
  const uniqueModels = useMemo(
    () => [...new Set(modelEntries.map((entry) => entry.id))].slice(0, 12),
    [modelEntries],
  );
  const pickCodex = useCallback(() => setAgent("codex"), []);
  const pickClaude = useCallback(() => setAgent("claude"), []);
  const pickTrae = useCallback(() => setAgent("traecli"), []);
  const pickOpenCode = useCallback(() => setAgent("opencode"), []);
  const pickProfile = useCallback(() => setMode("profile"), []);
  const pickReplace = useCallback(() => setMode("replace"), []);
  const toggleAdvanced = useCallback(() => setShowAdvanced((value) => !value), []);
  const handleConfigPath = useCallback((value: string) => setConfigPath(value), []);
  const handleModel = useCallback((value: string) => setModel(value), []);
  const pickModel = useCallback((id: string) => setModel(id), []);
  const submit = useCallback(
    () => onWrite(agent, mode, configPath, model),
    [onWrite, agent, mode, configPath, model],
  );
  const submitLabel = mode === "profile" ? "生成独立配置" : "替换原配置并备份";

  return (
    <SettingsCard>
      <Text style={styles.cardTitle}>Agent 接入</Text>
      <Text style={styles.hint}>
        选择要接入聚合代理的 Agent。推荐使用独立配置，不会修改现有客户端；替换原配置前会自动备份。
      </Text>
      <View style={styles.spacer} />
      <View style={styles.row}>
        <Button size="sm" variant={agent === "codex" ? "default" : "outline"} onPress={pickCodex}>
          Codex
        </Button>
        <Button size="sm" variant={agent === "claude" ? "default" : "outline"} onPress={pickClaude}>
          Claude Code
        </Button>
        <Button size="sm" variant={agent === "traecli" ? "default" : "outline"} onPress={pickTrae}>
          TRAE CLI
        </Button>
        <Button
          size="sm"
          variant={agent === "opencode" ? "default" : "outline"}
          onPress={pickOpenCode}
        >
          OpenCode
        </Button>
      </View>
      <Text style={styles.hint}>{selected.description}</Text>
      <View style={styles.spacer} />
      <View style={styles.block}>
        <Text style={styles.label}>接入方式</Text>
        <View style={styles.row}>
          <ChoiceButton
            active={mode === "profile"}
            onPress={pickProfile}
            testID="aggregator-agent-mode-profile"
          >
            独立配置（推荐）
          </ChoiceButton>
          <ChoiceButton
            active={mode === "replace"}
            onPress={pickReplace}
            testID="aggregator-agent-mode-replace"
          >
            替换原配置（自动备份）
          </ChoiceButton>
        </View>
        <Text style={styles.hint}>
          {mode === "profile"
            ? "生成 profile 目录与启动脚本，不影响当前客户端配置。"
            : `将写入 ${selected.label} 的现有配置，原文件会备份后再更新。`}
        </Text>
      </View>
      <View style={styles.field}>
        <Text style={styles.label}>默认模型（可选）</Text>
        {uniqueModels.length > 0 ? (
          <View style={styles.row} testID="aggregator-agent-model-suggestions">
            {uniqueModels.map((id) => (
              <Button
                key={id}
                size="sm"
                variant={model === id ? "default" : "outline"}
                onPress={() => pickModel(id)}
              >
                {id}
              </Button>
            ))}
          </View>
        ) : (
          <Text style={styles.hint}>保存并拉取聚合模型列表后，可直接点选默认模型。</Text>
        )}
        <Text style={styles.hint}>
          {uniqueModels.length > 0
            ? "点击上方模型快速填入，或在下方手动输入模型 ID。"
            : "可先保存配置并拉取模型列表，再回来选择。"}
        </Text>
        <TextField
          label="模型 ID"
          value={model}
          onChangeText={handleModel}
          placeholder={uniqueModels[0] ?? "ark-ep-xxx 或 ferry-xxx"}
          testID="aggregator-agent-model"
        />
      </View>
      <Button size="sm" variant="ghost" onPress={toggleAdvanced}>
        {showAdvanced ? "收起高级选项" : "高级选项（自定义配置文件路径）"}
      </Button>
      {showAdvanced ? (
        <View style={styles.block}>
          <TextField
            label="配置文件路径（可空）"
            value={configPath}
            onChangeText={handleConfigPath}
            placeholder={selected.defaultConfigHint}
            testID="aggregator-agent-config-path"
          />
          <Text style={styles.hint}>
            {mode === "replace"
              ? "留空使用该 Agent 的默认配置文件；填写后写入指定文件。"
              : "留空使用默认独立 profile 目录；填写后写入指定路径。"}
          </Text>
        </View>
      ) : null}
      <View style={styles.spacer} />
      <View style={styles.row}>
        <Button
          size="sm"
          variant={mode === "replace" ? "outline" : "default"}
          loading={busy}
          onPress={submit}
          testID="aggregator-agent-submit"
        >
          {submitLabel}
        </Button>
      </View>
      {result ? (
        <View style={styles.block} testID="aggregator-agent-result">
          <Text style={styles.cardTitle}>
            最近一次接入：{result.agent} · {result.mode === "profile" ? "独立配置" : "替换原配置"}
          </Text>
          <Text style={styles.hint}>配置文件：{result.configPath}</Text>
          {result.startCommandPath ? (
            <Text style={styles.hint}>启动脚本：{result.startCommandPath}</Text>
          ) : null}
          {result.backupPath ? (
            <Text style={styles.hint}>原配置备份：{result.backupPath}</Text>
          ) : null}
          {result.catalogPath ? (
            <Text style={styles.hint}>模型目录：{result.catalogPath}</Text>
          ) : null}
          {result.model ? <Text style={styles.hint}>默认模型：{result.model}</Text> : null}
        </View>
      ) : null}
    </SettingsCard>
  );
}
