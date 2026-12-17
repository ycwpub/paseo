import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { openCliLoginProfileForm } from "./cli-login-profile-form-model";
import { useHostFeature } from "@/runtime/host-features";
import type { CliLoginProfile } from "@getpaseo/protocol/tools/cli-login-profiles";

export function useCliLoginProfileFormModel({
  serverId,
  profile,
  onSaved,
  onClose,
}: {
  serverId: string;
  profile?: CliLoginProfile;
  onSaved: () => Promise<void>;
  onClose: () => void;
}) {
  const gateway = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId) && Boolean(gateway);
  const bytedcliSupported = useHostFeature(serverId, "cliLoginBytedcli");
  const customAdaptersSupported = useHostFeature(serverId, "cliLoginCustomAdapters");
  const [model] = useState(() =>
    openCliLoginProfileForm({
      serverId,
      profile,
      gateway,
      connected,
      bytedcliSupported,
      customAdaptersSupported,
    }),
  );
  const state = useSyncExternalStore(model.subscribe, model.getState, model.getState);

  useEffect(() => () => model.close(), [model]);
  useEffect(() => {
    model.applyRuntime({ gateway, connected, bytedcliSupported, customAdaptersSupported });
  }, [model, gateway, connected, bytedcliSupported, customAdaptersSupported]);

  const refresh = useCallback(async () => {
    try {
      await onSaved();
    } catch (error) {
      model.reportError(error);
    }
  }, [model, onSaved]);
  const save = useCallback(async () => {
    if (await model.save()) {
      await refresh();
      onClose();
    }
  }, [model, refresh, onClose]);
  return { model, state, save };
}
