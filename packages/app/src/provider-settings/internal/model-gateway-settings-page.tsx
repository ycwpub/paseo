import { SettingsCard, SettingsSection } from "@/components/settings";
import { ModelGatewayManagement } from "./model-gateway-panel";

export function ModelGatewaySettingsPage({ serverId }: { serverId: string }) {
  return (
    <SettingsSection title="协议转换（旧版 LiteLLM 兼容）" testID="model-gateway-settings-page">
      <SettingsCard>
        <ModelGatewayManagement serverId={serverId} />
      </SettingsCard>
    </SettingsSection>
  );
}
