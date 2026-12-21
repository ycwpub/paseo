/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Agent controls and model suggestion chips bind to the current card draft. */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { SettingsCard } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import { useHostFeature } from "@/runtime/host-features";
import {
  MODEL_AGGREGATOR_DEFAULT_PORT,
  type AggregatorAgent,
  type ModelAggregatorStatus,
} from "@getpaseo/protocol/model-aggregator";
import { ChoiceButton, TextField } from "./model-aggregator-controls";
import {
  feedbackStyleFor,
  useAggregatorHost,
  useAggregatorStyles,
  type ActionFeedback,
} from "./model-aggregator-host";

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
  connectionHint?: string;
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
  connectionHint,
  onWrite,
}: AggregatorAgentCardProps) {
  const styles = useAggregatorStyles();
  const [agent, setAgent] = useState<AggregatorAgent>("codex");
  const [mode, setMode] = useState<"profile" | "replace">("profile");
  const [configPath, setConfigPath] = useState("");
  const [model, setModel] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);

  const selected = AGENT_OPTIONS.find((option) => option.id === agent) ?? AGENT_OPTIONS[0]!;
  const uniqueModels = useMemo(
    () => [...new Set((models ?? []).map((entry) => entry.id))],
    [models],
  );
  const modelOptions = useMemo(
    () => uniqueModels.map((id) => ({ id, value: id, label: id })),
    [uniqueModels],
  );
  const selectedModelDisplay = useMemo(() => (model ? { label: model } : null), [model]);
  const pickCodex = useCallback(() => setAgent("codex"), []);
  const pickClaude = useCallback(() => setAgent("claude"), []);
  const pickTrae = useCallback(() => setAgent("traecli"), []);
  const pickOpenCode = useCallback(() => setAgent("opencode"), []);
  const pickProfile = useCallback(() => setMode("profile"), []);
  const pickReplace = useCallback(() => setMode("replace"), []);
  const toggleAdvanced = useCallback(() => setShowAdvanced((value) => !value), []);
  const handleConfigPath = useCallback((value: string) => setConfigPath(value), []);
  const handleModel = useCallback((value: string) => setModel(value), []);
  const handleSelectModel = useCallback((value: string) => setModel(value), []);
  const submit = useCallback(
    () => onWrite(agent, mode, configPath, model),
    [onWrite, agent, mode, configPath, model],
  );
  const submitLabel = mode === "profile" ? "生成独立配置" : "替换原配置并备份";

  return (
    <SettingsCard>
      <Text style={styles.cardTitle}>Agent 接入</Text>
      <Text style={styles.hint}>
        接入本机 Codex / Claude Code / TRAE CLI /
        OpenCode，可使用本机或远端模型聚合代理（使用全部下游模型，不绑定单个转发目标）。推荐使用独立配置，不会修改现有客户端；替换原配置前会自动备份。
      </Text>
      {connectionHint ? (
        <Text style={styles.hint} testID="aggregator-agent-connection">
          {connectionHint}
        </Text>
      ) : null}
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
        <SelectField
          label="默认模型（可选）"
          value={model || null}
          selectedDisplay={selectedModelDisplay}
          options={modelOptions}
          onChange={handleSelectModel}
          placeholder="选择默认模型"
          emptyText="暂无可用模型"
          searchable
          size="sm"
          testID="aggregator-agent-model-suggestions"
          triggerTestID="aggregator-agent-model-select"
        />
        <Text style={styles.hint}>
          {uniqueModels.length > 0
            ? "从下拉框选择，或在下方手动输入模型 ID。"
            : "保存并拉取聚合模型列表后，可从下拉框选择默认模型，或在下方手动输入模型 ID。"}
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

/** Agent access section shown on the top-level Agents & Models page. */
export function ModelAggregatorAgentSection({ serverId }: { serverId: string }) {
  const enabled = useHostFeature(serverId, "modelAggregator");
  const host = useAggregatorHost(serverId, enabled);
  const styles = useAggregatorStyles();
  const [feedback, setFeedback] = useState<ActionFeedback | null>(null);
  const [modelsRequested, setModelsRequested] = useState(false);
  const status = host.status;
  const hostAct = host.act;

  useEffect(() => {
    if (!enabled || !status || modelsRequested) return;
    setModelsRequested(true);
    if (status.models === undefined) void hostAct({ type: "listModels" }, "listModels");
  }, [enabled, hostAct, modelsRequested, status]);

  const handleWrite = useCallback(
    async (
      agent: AggregatorAgent,
      mode: "profile" | "replace",
      configPath: string,
      model: string,
    ) => {
      setFeedback(null);
      const response = await host.act(
        {
          type: "writeAgentProfile",
          agent,
          mode,
          ...(configPath.trim() ? { configPath: configPath.trim() } : {}),
          ...(model.trim() ? { model: model.trim() } : {}),
          makeDefault: mode === "replace",
        },
        "agentProfile",
      );
      if (response.ok) {
        const result = response.status?.agentProfile;
        setFeedback({
          tone: "success",
          text:
            mode === "profile"
              ? `已生成 ${agent} 独立配置${
                  result?.startCommandPath ? `：${result.startCommandPath}` : "。"
                }`
              : `已替换 ${agent} 配置${
                  result?.backupPath ? `，原配置备份在 ${result.backupPath}` : "。"
                }`,
        });
      } else {
        setFeedback({ tone: "error", text: response.error ?? "写入 Agent 配置失败。" });
      }
    },
    [host],
  );

  if (!enabled) return null;
  const mode = status?.mode ?? status?.config?.mode ?? "local";
  const remoteUrl = status?.config?.remote?.url;
  const localUrl = `http://${status?.host ?? "127.0.0.1"}:${
    status?.port ?? MODEL_AGGREGATOR_DEFAULT_PORT
  }`;
  const connectionHint =
    mode === "remote"
      ? `当前接入远端模型聚合代理：${remoteUrl ?? "未配置"}。`
      : `当前接入本机模型聚合代理：${localUrl}。`;

  return (
    <View>
      <AggregatorAgentCard
        models={status?.models}
        result={status?.agentProfile}
        busy={host.busyKey === "agentProfile"}
        connectionHint={connectionHint}
        onWrite={handleWrite}
      />
      {feedback ? (
        <Text style={[styles.feedback, feedbackStyleFor(feedback.tone, styles)]}>
          {feedback.text}
        </Text>
      ) : null}
    </View>
  );
}
