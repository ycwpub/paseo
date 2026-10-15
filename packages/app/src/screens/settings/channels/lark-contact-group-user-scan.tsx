import { type ComponentProps, useCallback, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { LarkDirectoryChat, LarkDirectoryUser } from "@getpaseo/protocol/messages";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SettingsSection } from "@/screens/settings/settings-section";
import { settingsStyles } from "@/styles/settings";
import { formatLarkUserLabel } from "./lark-directory-format";
import { LarkChatDirectoryField } from "./lark-directory-fields";
import { parseLarkContactGroupUserScanDays } from "./lark-contact-group-user-scan-range";

export function LarkContactGroupUserScan({
  appId,
  chats,
  connected,
  resolveChats,
  onScan,
}: {
  appId: string | null;
  chats: readonly LarkDirectoryChat[];
  connected: boolean;
  resolveChats: (appId: string, query: string) => Promise<LarkDirectoryChat[]>;
  onScan: (
    appId: string,
    chatId: string,
    lookbackMinutes: number,
  ) => Promise<{ users: LarkDirectoryUser[]; scannedMessageCount: number }>;
}) {
  const [chatId, setChatId] = useState<string | null>(null);
  const [days, setDays] = useState("7");
  const [scanning, setScanning] = useState(false);
  const [result, setResult] = useState<{
    users: LarkDirectoryUser[];
    scannedMessageCount: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const handleChatIdChange = useCallback((value: string) => setChatId(value || null), []);
  const handleScan = useCallback(async () => {
    const normalizedAppId = appId?.trim();
    if (!normalizedAppId || !chatId) {
      setError("请选择飞书机器人和要扫描的群");
      return;
    }
    let lookbackMinutes: number;
    try {
      lookbackMinutes = parseLarkContactGroupUserScanDays(days);
    } catch (scanError) {
      setError(scanError instanceof Error ? scanError.message : String(scanError));
      return;
    }
    setScanning(true);
    setError(null);
    try {
      setResult(await onScan(normalizedAppId, chatId, lookbackMinutes));
    } catch (scanError) {
      setResult(null);
      setError(scanError instanceof Error ? scanError.message : String(scanError));
    } finally {
      setScanning(false);
    }
  }, [appId, chatId, days, onScan]);

  return (
    <SettingsSection title="扫描群内用户">
      <View style={styles.formCard}>
        <Text style={settingsStyles.rowHint}>
          仅使用机器人身份读取已加入群的历史消息，提取发言人的 ou_id 和姓名并写入本地通讯录；
          不发送消息，也不查询或扩大飞书应用通讯录范围。
        </Text>
        <LarkChatDirectoryField
          label="飞书群"
          hint="可从本地群目录选择，或按群名称、oc_xxx 查询；机器人必须已加入该群。"
          appId={appId ?? ""}
          chatId={chatId ?? ""}
          chats={chats}
          onChange={handleChatIdChange}
          resolveChats={resolveChats}
          disabled={!connected || !appId}
          testID="host-page-lark-contact-group-scan-chat"
        />
        <Field label="最近时间范围（天）" error={error}>
          <FormTextInput
            value={days}
            onChangeText={setDays}
            keyboardType="number-pad"
            placeholder="7"
            testID="host-page-lark-contact-group-scan-days"
          />
        </Field>
        <Button
          variant="outline"
          onPress={handleScan}
          loading={scanning}
          disabled={!connected || scanning || !appId || !chatId}
          testID="host-page-lark-contact-group-scan"
        >
          扫描并写入通讯录
        </Button>
        {result ? (
          <View testID="host-page-lark-contact-group-scan-result">
            <Text style={settingsStyles.rowTitle}>
              已扫描 {result.scannedMessageCount} 条消息，新增或更新 {result.users.length} 名联系人
            </Text>
            {result.users.map((user) => (
              <Text key={`${user.appId}:${user.openId}`} style={settingsStyles.rowHint}>
                {formatLarkUserLabel(user)}
              </Text>
            ))}
          </View>
        ) : null}
      </View>
    </SettingsSection>
  );
}

export function OptionalLarkContactGroupUserScan({
  supported,
  ...props
}: ComponentProps<typeof LarkContactGroupUserScan> & { supported: boolean }) {
  if (!supported) return null;
  return <LarkContactGroupUserScan {...props} />;
}

const styles = StyleSheet.create((theme) => ({
  formCard: {
    gap: theme.spacing[4],
  },
}));
