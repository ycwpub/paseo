import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import type { ArkConnection } from "@getpaseo/protocol/ark-models";
import { useCurrentOverlayLayer } from "@/lib/overlay-root";
import { useProviderSettingsStore } from "@/stores/provider-settings-store";
import { ArkProviderDetailSheet } from "./ark-provider-detail";
import { ManagedProviderActions } from "./managed-provider-actions";
import {
  findArkProvider,
  useArkProviderIdentity,
  useModelManagement,
} from "./model-management-state";

const DetailSelectionContext = createContext<((connection: ArkConnection) => void) | null>(null);

/** Keep an open detail independent of rows removed by a refreshed picker projection. */
export function ModelBrowserManagement({
  serverId,
  children,
}: {
  serverId: string | null;
  children: ReactNode;
}) {
  const [selection, setSelection] = useState<ArkConnection | null>(null);
  const close = useCallback(() => setSelection(null), []);
  return (
    <DetailSelectionContext.Provider value={setSelection}>
      {children}
      {serverId && selection ? (
        <ArkProviderDetailSheet serverId={serverId} connection={selection} onClose={close} />
      ) : null}
    </DetailSelectionContext.Provider>
  );
}

export function ModelBrowserProviderActions({
  serverId,
  providerId,
  providerLabel,
}: {
  serverId: string;
  providerId: string;
  providerLabel: string;
}) {
  const { config } = useModelManagement(serverId);
  const layer = useCurrentOverlayLayer();
  const [selection, setSelection] = useState<ArkConnection | null>(null);
  const openDetail = useContext(DetailSelectionContext) ?? setSelection;
  const ark = findArkProvider(config?.arkConnections ?? {}, providerId);
  const arkIdentity = useArkProviderIdentity(providerId, ark);
  const details = useCallback(() => {
    if (ark) openDetail(ark);
    else if (!arkIdentity)
      useProviderSettingsStore
        .getState()
        .open({ serverId, provider: providerId, overlayParentLayer: layer });
  }, [ark, arkIdentity, layer, openDetail, providerId, serverId]);
  const close = useCallback(() => setSelection(null), []);
  return (
    <>
      <ManagedProviderActions
        serverId={serverId}
        provider={providerId}
        arkProvider={arkIdentity}
        label={ark?.providerName ?? providerLabel}
        onDetails={details}
        detailsTestID={`selector-header-settings-${providerId}`}
      />
      {selection ? (
        <ArkProviderDetailSheet serverId={serverId} connection={selection} onClose={close} />
      ) : null}
    </>
  );
}
