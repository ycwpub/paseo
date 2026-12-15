import type { ComponentProps } from "react";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { ProviderDetailPage } from "./provider-detail-page";
import { ArkProviderPage } from "./ark-provider-page";
import type { ArkPage } from "./ark-page-route";
import { findArkProvider } from "./model-management-state";

export function ApiProviderDetailPage(
  props: ComponentProps<typeof ProviderDetailPage> & { apiPage?: ArkPage },
) {
  const { config } = useDaemonConfig(props.serverId);
  const ark = findArkProvider(config?.arkConnections ?? {}, props.provider);
  if (props.apiPage || ark)
    return (
      <ArkProviderPage
        serverId={props.serverId}
        provider={props.provider}
        apiPage={props.apiPage}
      />
    );
  return <ProviderDetailPage {...props} />;
}
