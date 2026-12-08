import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { confirmDialog, type ConfirmDialogInput } from "@/utils/confirm-dialog";
import { openScriptToolForm } from "./script-tool-form-model";

export function useScriptToolFormModel({
  serverId,
  id,
  onSaved,
  onClose,
}: {
  serverId: string;
  id?: string;
  onSaved: () => Promise<void>;
  onClose: () => void;
}) {
  const gateway = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId) && Boolean(gateway);
  const supported = useHostFeature(serverId, "customScriptTools");
  const [model] = useState(() =>
    openScriptToolForm({ serverId, id, gateway, connected, supported }),
  );
  const state = useSyncExternalStore(model.subscribe, model.getState, model.getState);

  useEffect(() => () => model.close(), [model]);
  useEffect(() => {
    model.applyRuntime({ gateway, connected, supported });
    void model.load();
  }, [model, gateway, connected, supported]);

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
  const deleteTool = useCallback(
    async (confirmation: ConfirmDialogInput) => {
      if (!model.getState().canDelete) return;
      try {
        if (!(await confirmDialog(confirmation))) return;
        if (await model.delete()) {
          await refresh();
          onClose();
        }
      } catch (error) {
        model.reportError(error);
      }
    },
    [model, onClose, refresh],
  );

  return { model, state, save, deleteTool };
}
