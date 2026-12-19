import { SettingsCard, SettingsSection } from "@/components/settings";
import { ModelGatewayManagement } from "./model-gateway-panel";

export function ModelGatewaySettingsPage({ serverId }: { serverId: string }) {
  return (
    <SettingsSection title="模型协议转换代理" testID="model-gateway-settings-page">
      <SettingsCard>
        <ModelGatewayManagement serverId={serverId} />
      </SettingsCard>
    </SettingsSection>
  );
}
