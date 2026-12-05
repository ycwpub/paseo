/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-jsx-as-prop -- Editable Hook rows bind controls to row identity. */
import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { AGENT_HOOK_EVENTS, type AgentHookEvent } from "@getpaseo/protocol/messages";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { SettingsGroup } from "@/components/settings/headings/settings-group";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { settingsStyles } from "@/styles/settings";
import {
  agentHooksConfigToDraft,
  agentHooksDraftToConfig,
  createAgentHookDraft,
  validateAgentHooksDraft,
  type AgentHookDraft,
  type AgentHooksDraft,
} from "./agent-hooks-model";

const EVENT_LABELS: Record<AgentHookEvent, string> = {
  SessionStart: "SessionStart：会话启动",
  UserPromptSubmit: "UserPromptSubmit：用户提交 Prompt",
  PreToolUse: "PreToolUse：工具真正执行前",
  PermissionRequest: "PermissionRequest：工具需要授权时",
  PostToolUse: "PostToolUse：工具执行完成后",
  PreCompact: "PreCompact：上下文压缩前",
  PostCompact: "PostCompact：上下文压缩后",
  SubagentStart: "SubagentStart：子 Agent 启动",
  SubagentStop: "SubagentStop：子 Agent 结束",
  Stop: "Stop：当前 Agent 回合准备结束",
};

const EVENT_OPTIONS: SelectFieldOption<AgentHookEvent>[] = AGENT_HOOK_EVENTS.map((event) => ({
  id: event,
  value: event,
  label: EVENT_LABELS[event],
}));

const FAILURE_OPTIONS: SelectFieldOption<"continue" | "block">[] = [
  { id: "continue", value: "continue", label: "失败后继续" },
  { id: "block", value: "block", label: "失败时阻止（仅前置事件）" },
];

function HookRow({
  hook,
  onChange,
  onRemove,
}: {
  hook: AgentHookDraft;
  onChange(hook: AgentHookDraft): void;
  onRemove(): void;
}) {
  return (
    <View style={styles.hookCard}>
      <View style={styles.headerRow}>
        <View style={styles.enabledCopy}>
          <Text style={settingsStyles.rowTitle}>{hook.id || "未命名 Hook"}</Text>
          <Text style={settingsStyles.rowHint}>{EVENT_LABELS[hook.event]}</Text>
        </View>
        <Switch
          value={hook.enabled}
          onValueChange={(enabled) => onChange({ ...hook, enabled })}
          accessibilityLabel={`启用 ${hook.id || "Hook"}`}
        />
        <Button size="sm" variant="destructive" onPress={onRemove}>
          删除
        </Button>
      </View>
      <View style={styles.fields}>
        <Field label="Hook ID">
          <FormTextInput
            value={hook.id}
            onChangeText={(id) => onChange({ ...hook, id })}
            placeholder="例如 review-tool"
          />
        </Field>
        <SelectField
          label="Hook 类型"
          value={hook.event}
          selectedDisplay={null}
          options={EVENT_OPTIONS}
          onChange={(event) => onChange({ ...hook, event })}
          placeholder="选择 Hook 类型"
          emptyText="暂无 Hook 类型"
        />
        <Field label="命令">
          <FormTextInput
            value={hook.command}
            onChangeText={(command) => onChange({ ...hook, command })}
            placeholder="/usr/local/bin/my-hook"
          />
        </Field>
        <Field label="参数（每行一个）">
          <FormTextInput
            multiline
            value={hook.argsText}
            onChangeText={(argsText) => onChange({ ...hook, argsText })}
            placeholder={"--mode\nstrict"}
          />
        </Field>
        <Field label="环境变量（每行 KEY=VALUE）">
          <FormTextInput
            multiline
            value={hook.envText}
            onChangeText={(envText) => onChange({ ...hook, envText })}
            placeholder={"TEAM=payments\nMODE=strict"}
          />
        </Field>
        <Field label="超时（毫秒）">
          <FormTextInput
            value={hook.timeoutMsText}
            onChangeText={(timeoutMsText) => onChange({ ...hook, timeoutMsText })}
            keyboardType="number-pad"
          />
        </Field>
        <SelectField
          label="失败策略"
          value={hook.failureMode}
          selectedDisplay={null}
          options={FAILURE_OPTIONS}
          onChange={(failureMode) => onChange({ ...hook, failureMode })}
          placeholder="选择失败策略"
          emptyText="暂无失败策略"
          hint="只有 UserPromptSubmit、PreToolUse、PermissionRequest 支持阻止。"
        />
      </View>
    </View>
  );
}

let nextHookRowId = 0;

export function HostHooksPage({ serverId }: { serverId: string }) {
  const supported = useHostFeature(serverId, "configuredAgentHooks");
  const connected = useHostRuntimeIsConnected(serverId);
  const { config, isLoading, patchConfig } = useDaemonConfig(serverId);
  const [draft, setDraft] = useState<AgentHooksDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (config) setDraft(agentHooksConfigToDraft(config.agentHooks));
  }, [config]);

  const save = useCallback(async () => {
    if (!draft) return;
    const errors = validateAgentHooksDraft(draft);
    if (errors.length > 0) {
      setError(errors.join("\n"));
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      await patchConfig({ agentHooks: agentHooksDraftToConfig(draft) });
      setNotice("Hooks 已保存；新建或重载 Agent 会话后生效");
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError));
    } finally {
      setSaving(false);
    }
  }, [draft, patchConfig]);

  if (!supported) {
    return (
      <Alert
        variant="warning"
        title="当前 Host 不支持自定义 Hooks"
        description="请升级 Host 后再配置。"
      />
    );
  }
  if (!draft) {
    return (
      <Text style={settingsStyles.rowHint}>{isLoading ? "正在加载 Hooks…" : "无法读取 Hooks"}</Text>
    );
  }

  return (
    <SettingsGroup
      title="Hooks"
      info="统一配置 Codex、Claude 和 Trae 的 Agent 生命周期 Hook。配置在新建或重载会话后生效。"
    >
      <SettingsSection title="安全提示">
        <Alert
          variant="warning"
          title="Hook 会执行本机命令"
          description="仅配置你信任的命令。Hook 继承 daemon 的运行环境，在 Agent 工作目录执行，并从 stdin 接收 Provider 的 Hook JSON。退出码 0 表示成功。"
        />
      </SettingsSection>
      <SettingsSection title="全局开关" flush>
        <View style={styles.switchRow}>
          <View style={styles.enabledCopy}>
            <Text style={settingsStyles.rowTitle}>启用自定义 Hooks</Text>
            <Text style={settingsStyles.rowHint}>关闭时不执行任何自定义 Hook。</Text>
          </View>
          <Switch
            value={draft.enabled}
            onValueChange={(enabled) => setDraft({ ...draft, enabled })}
            accessibilityLabel="启用自定义 Hooks"
          />
        </View>
      </SettingsSection>
      <SettingsSection
        title="Hook 列表"
        trailing={
          <Button
            size="sm"
            variant="ghost"
            onPress={() => {
              nextHookRowId += 1;
              const rowId = `new-${Date.now().toString(36)}-${nextHookRowId}`;
              setDraft({
                ...draft,
                hooks: [...draft.hooks, createAgentHookDraft(rowId)],
              });
            }}
          >
            新增 Hook
          </Button>
        }
        flush
      >
        {draft.hooks.length === 0 ? (
          <Text style={styles.empty}>暂无 Hook。新增后可选择事件并配置命令。</Text>
        ) : (
          draft.hooks.map((hook) => (
            <HookRow
              key={hook.rowId}
              hook={hook}
              onChange={(next) =>
                setDraft({
                  ...draft,
                  hooks: draft.hooks.map((entry) => (entry.rowId === hook.rowId ? next : entry)),
                })
              }
              onRemove={() =>
                setDraft({
                  ...draft,
                  hooks: draft.hooks.filter((entry) => entry.rowId !== hook.rowId),
                })
              }
            />
          ))
        )}
      </SettingsSection>
      <SettingsSection title="保存">
        <View style={styles.saveRow}>
          <View style={styles.enabledCopy}>
            {error ? <Text style={settingsStyles.rowError}>{error}</Text> : null}
            {notice ? <Text style={settingsStyles.rowHint}>{notice}</Text> : null}
          </View>
          <Button disabled={!connected || saving} loading={saving} onPress={save}>
            保存 Hooks
          </Button>
        </View>
      </SettingsSection>
    </SettingsGroup>
  );
}

const styles = StyleSheet.create((theme) => ({
  switchRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: theme.spacing[4],
    justifyContent: "space-between",
    padding: theme.spacing[4],
  },
  headerRow: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[3],
  },
  enabledCopy: {
    flex: 1,
    gap: theme.spacing[1],
  },
  hookCard: {
    borderTopColor: theme.colors.border,
    borderTopWidth: 1,
    gap: theme.spacing[4],
    padding: theme.spacing[4],
  },
  fields: {
    gap: theme.spacing[3],
  },
  empty: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    padding: theme.spacing[4],
  },
  saveRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: theme.spacing[4],
    justifyContent: "space-between",
    padding: theme.spacing[4],
  },
}));
