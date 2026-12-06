import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { LarkChannelBotStatus } from "@getpaseo/protocol/messages";
import { Button } from "@/components/ui/button";
import { settingsStyles } from "@/styles/settings";
import { openExternalUrl } from "@/utils/open-external-url";

export function LarkBotConsoleAction({
  bot,
}: {
  bot: Pick<LarkChannelBotStatus, "id" | "appId" | "domain">;
}) {
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const appId = bot.appId?.trim();
  const open = useCallback(async () => {
    if (!appId || opening) return;
    setOpening(true);
    setError(null);
    const host = bot.domain === "lark" ? "open.larksuite.com" : "open.feishu.cn";
    try {
      await openExternalUrl(`https://${host}/app/${encodeURIComponent(appId)}`);
    } catch (reason) {
      setError(`打开后台失败：${reason instanceof Error ? reason.message : String(reason)}`);
    } finally {
      setOpening(false);
    }
  }, [appId, bot.domain, opening]);
  const onPress = useCallback(() => void open(), [open]);

  return (
    <View style={styles.action}>
      <Button
        size="sm"
        variant="outline"
        onPress={onPress}
        loading={opening}
        disabled={!appId}
        accessibilityHint={!appId ? "未配置 App ID" : "在浏览器中打开此机器人的后台管理页面"}
        testID={`host-page-lark-bot-console-${bot.id}`}
      >
        后台管理
      </Button>
      {!appId ? <Text style={settingsStyles.rowHint}>未配置 App ID</Text> : null}
      {error ? <Text style={settingsStyles.rowError}>{error}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  action: { alignItems: "flex-start", flexShrink: 1, maxWidth: "100%" },
});
