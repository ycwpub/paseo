import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import type { ArkAgent } from "@getpaseo/protocol/ark-models";
import { Button } from "@/components/ui/button";
import { CheckboxRow } from "@/components/ui/checkbox";
import { useHostFeature } from "@/runtime/host-features";
import type { ArkAction } from "./ark-form-store";
const style = { gap: 12 };

export function ArkAgentLauncher({
  serverId,
  agent,
  busy,
  run,
  profilePath,
}: {
  serverId: string;
  agent: ArkAgent;
  busy: ArkAction | null;
  run: (action: ArkAction, makeDefault?: boolean) => Promise<void>;
  profilePath: string | null;
}) {
  const supported = useHostFeature(serverId, "modelGatewayRouting");
  const [makeDefault, setMakeDefault] = useState(false);
  const toggle = useCallback(() => setMakeDefault((previous) => !previous), []);
  const generate = useCallback(() => {
    void run("profile", agent === "claude" && makeDefault);
  }, [run, agent, makeDefault]);
  if (!supported) return <Text>升级主机后可生成此模型的独立启动文件。</Text>;
  return (
    <View style={style}>
      <Text>为当前模型与 Agent 生成独立启动文件，使用上方连接配置。</Text>
      {agent === "claude" ? (
        <CheckboxRow
          checked={makeDefault}
          onToggle={toggle}
          disabled={busy !== null}
          accessibilityLabel="同步为 Claude 默认连接"
        >
          <Text>同步为 Claude 默认连接（保留原配置备份）</Text>
        </CheckboxRow>
      ) : null}
      <Button
        variant="outline"
        onPress={generate}
        disabled={busy !== null}
        testID="ark-agent-profile"
      >
        生成独立启动文件
      </Button>
      {profilePath ? (
        <Text selectable testID="ark-agent-profile-path">
          启动文件：{profilePath}
        </Text>
      ) : null}
    </View>
  );
}
