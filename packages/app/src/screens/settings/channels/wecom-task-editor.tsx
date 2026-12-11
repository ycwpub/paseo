import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type {
  LarkRuleTree,
  WecomAutomationTask,
  WecomManagedBot,
  WecomManagementOperation,
} from "@getpaseo/protocol/messages";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SelectField } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { settingsStyles } from "@/styles/settings";
import { LarkRuleTreeEditor } from "./lark-rule-tree-editor";
import { WecomExecutionFields, wecomExecutionForm } from "./wecom-execution-fields";
import { renderWecomRuleLeaf } from "./wecom-rule-leaf-fields";

const defaultPrompts = {
  proxy: "作为 AI 替身回答发给机器人的私聊。回复时说明这是 AI 自动回复，最终结论以本人确认为准。",
  group: "分析发给机器人的群消息，给出简洁、可执行的处理建议。",
};

function initialBotKey(task: WecomAutomationTask | undefined, bots: WecomManagedBot[]) {
  return task?.botKey ?? bots[0]?.botKey ?? "";
}

export function WecomTaskEditor({
  serverId,
  bots,
  task,
  kind,
  busy,
  onSave,
  onBack,
}: {
  serverId: string;
  bots: WecomManagedBot[];
  task?: WecomAutomationTask;
  kind: WecomAutomationTask["kind"];
  busy: boolean;
  onSave: (operation: WecomManagementOperation) => Promise<unknown>;
  onBack: () => void;
}) {
  const [id] = useState(() => task?.id ?? crypto.randomUUID());
  const [botKey, setBotKey] = useState(() => initialBotKey(task, bots));
  const [name, setName] = useState(task?.name ?? "");
  const [enabled, setEnabled] = useState(task?.enabled ?? false);
  const [prompt, setPrompt] = useState(task?.prompt ?? defaultPrompts[kind]);
  const [whitelist, setWhitelist] = useState<LarkRuleTree | null>(task?.whitelist ?? null);
  const [blacklist, setBlacklist] = useState<LarkRuleTree | null>(task?.blacklist ?? null);
  const [execution, setExecution] = useState(() => wecomExecutionForm(task));
  const [error, setError] = useState<string | null>(null);
  const options = bots.map((bot) => ({
    id: bot.botKey,
    value: bot.botKey,
    label: bot.config.name || bot.config.botId,
    description: bot.status.message,
  }));
  const save = useCallback(() => {
    if (busy) return;
    if (!botKey || !name.trim() || !prompt.trim()) {
      setError("请选择机器人并填写名称和提示词");
      return;
    }
    setError(null);
    void onSave({
      action: "saveTask",
      task: {
        id,
        botKey,
        kind,
        name: name.trim(),
        enabled,
        prompt: prompt.trim(),
        whitelist: whitelist ?? undefined,
        blacklist: blacklist ?? undefined,
        ...execution,
      },
    })
      .then(onBack)
      .catch((reason) => setError(reason instanceof Error ? reason.message : String(reason)));
  }, [
    blacklist,
    botKey,
    busy,
    enabled,
    execution,
    id,
    kind,
    name,
    onBack,
    onSave,
    prompt,
    whitelist,
  ]);
  return (
    <SettingsSection
      title={`${task ? "编辑" : "新增"}${kind === "proxy" ? "替身" : "群消息处理"}`}
      testID="wecom-task-editor"
    >
      <View style={styles.form}>
        <SelectField
          label="机器人"
          value={botKey}
          selectedDisplay={options.find((option) => option.value === botKey) ?? null}
          options={options}
          onChange={setBotKey}
          placeholder="选择机器人"
          emptyText="请先申请或添加机器人"
          disabled={busy}
        />
        <Field label="任务名称">
          <FormTextInput
            initialValue={name}
            onChangeText={setName}
            accessibilityLabel="任务名称"
            editable={!busy}
          />
        </Field>
        <Text style={settingsStyles.rowHint}>
          {kind === "proxy"
            ? "仅处理发给该机器人的私聊；企业微信当前接口不能扫描本人其他私聊。"
            : "仅处理平台实际推送给机器人的群消息；不读取历史群消息。"}
        </Text>
        <WecomExecutionFields
          serverId={serverId}
          value={execution}
          onChange={setExecution}
          disabled={busy}
          inherited={bots.find((bot) => bot.botKey === botKey)?.config}
          taskPermissions
        />
        <Field label="提示词">
          <FormTextInput
            initialValue={prompt}
            onChangeText={setPrompt}
            accessibilityLabel="提示词"
            multiline
            numberOfLines={5}
            editable={!busy}
          />
        </Field>
        <Text style={settingsStyles.rowHint}>
          规则支持消息正文、用户 ID、群 ID 和 Python；企业微信回调不提供群名、用户邮箱等目录字段。
        </Text>
        <LarkRuleTreeEditor
          label="白名单"
          hint="为空时允许机器人已授权账号；或/且只组合子条件，叶子返回布尔值。"
          tree={whitelist}
          onChange={setWhitelist}
          stage="all"
          renderLeaf={renderWecomRuleLeaf}
          inputSupported
          disabled={busy}
        />
        <LarkRuleTreeEditor
          label="黑名单"
          hint="黑名单优先；匹配或规则报错时不执行。"
          tree={blacklist}
          onChange={setBlacklist}
          stage="all"
          renderLeaf={renderWecomRuleLeaf}
          inputSupported
          disabled={busy}
        />
        <View style={settingsStyles.row}>
          <Text style={settingsStyles.rowTitle}>启用任务</Text>
          <Switch
            value={enabled}
            onValueChange={setEnabled}
            disabled={busy}
            accessibilityLabel="启用任务"
          />
        </View>
        {error ? <Text style={settingsStyles.rowError}>{error}</Text> : null}
        <Button onPress={save} disabled={busy} loading={busy}>
          保存
        </Button>
        <Button variant="outline" onPress={onBack} disabled={busy}>
          取消
        </Button>
      </View>
    </SettingsSection>
  );
}
const styles = StyleSheet.create((theme) => ({ form: { gap: theme.spacing[4], minWidth: 0 } }));
