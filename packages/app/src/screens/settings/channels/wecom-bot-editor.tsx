import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { WecomManagedBot, WecomManagementOperation } from "@getpaseo/protocol/messages";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { Switch } from "@/components/ui/switch";
import { settingsStyles } from "@/styles/settings";
import { WecomExecutionFields, wecomExecutionForm } from "./wecom-execution-fields";

export function WecomBotEditor({
  serverId,
  bot,
  busy,
  onSave,
  onBack,
}: {
  serverId: string;
  bot?: WecomManagedBot;
  busy: boolean;
  onSave: (operation: WecomManagementOperation) => Promise<unknown>;
  onBack: () => void;
}) {
  const [name, setName] = useState(bot?.config.name ?? "");
  const [botId, setBotId] = useState(bot?.config.botId ?? "");
  const [secret, setSecret] = useState("");
  const [secretRevision, setSecretRevision] = useState(0);
  const [enabled, setEnabled] = useState(bot?.config.enabled ?? false);
  const [users, setUsers] = useState((bot?.config.allowedUsers ?? []).join("\n"));
  const [execution, setExecution] = useState(() => wecomExecutionForm(bot?.config));
  const [error, setError] = useState<string | null>(null);
  const keepSecret = Boolean(bot?.config.hasSecret && botId.trim() === bot.config.botId);
  const save = useCallback(() => {
    if (busy) return;
    if (!botId.trim()) {
      setError("请输入企业微信机器人 Bot ID");
      return;
    }
    if (!secret.trim() && !keepSecret) {
      setError("请输入企业微信机器人 Secret");
      return;
    }
    const allowedUsers = [...new Set(users.split(/[\s,]+/u).filter(Boolean))];
    if (allowedUsers.includes("*")) {
      setError("允许账号必须是具体用户 ID，不能使用 *");
      return;
    }
    setError(null);
    void onSave({
      action: "saveBot",
      botKey: bot?.botKey,
      config: {
        botId: botId.trim(),
        secret: secret.trim() || undefined,
        name: name.trim(),
        enabled,
        allowedUsers,
        ...execution,
      },
    })
      .then(() => {
        setSecret("");
        onBack();
        return undefined;
      })
      .catch((reason) => {
        setSecret("");
        setSecretRevision((current) => current + 1);
        setError(reason instanceof Error ? reason.message : String(reason));
      });
  }, [bot, botId, busy, enabled, execution, keepSecret, name, onBack, onSave, secret, users]);
  return (
    <SettingsSection
      title={bot ? "编辑企业微信机器人" : "添加企业微信机器人"}
      testID="wecom-bot-editor"
    >
      <View style={styles.form}>
        <Field label="本地备注" hint="仅用于 Paseo，不修改企业微信原生名称">
          <FormTextInput
            initialValue={name}
            onChangeText={setName}
            accessibilityLabel="本地备注"
            editable={!busy}
          />
        </Field>
        <Field label="Bot ID">
          <FormTextInput
            initialValue={botId}
            onChangeText={setBotId}
            accessibilityLabel="Bot ID"
            editable={!busy}
          />
        </Field>
        <Field label="Secret" hint={keepSecret ? "留空保留已保存凭据" : "凭据仅保存到此主机"}>
          <FormTextInput
            initialValue={secret}
            resetKey={secretRevision}
            onChangeText={setSecret}
            accessibilityLabel="Secret"
            secureTextEntry
            editable={!busy}
          />
        </Field>
        <WecomExecutionFields
          serverId={serverId}
          value={execution}
          onChange={setExecution}
          disabled={busy}
        />
        <Field
          label="允许操作和审批的账号"
          hint="每行一个企业微信用户 ID；规则只能进一步限制这些账号"
        >
          <FormTextInput
            initialValue={users}
            onChangeText={setUsers}
            accessibilityLabel="允许操作和审批的账号"
            multiline
            numberOfLines={3}
            editable={!busy}
          />
        </Field>
        <Text style={settingsStyles.rowHint}>
          已验证本人：{bot?.config.ownerUserId || "尚未绑定，请保存后进行本人身份配对"}
        </Text>
        <View style={settingsStyles.row}>
          <Text style={settingsStyles.rowTitle}>启用机器人</Text>
          <Switch
            value={enabled}
            onValueChange={setEnabled}
            disabled={busy}
            accessibilityLabel="启用机器人"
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
