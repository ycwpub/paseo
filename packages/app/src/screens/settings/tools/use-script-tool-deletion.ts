import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { confirmDialog } from "@/utils/confirm-dialog";
import type { ScriptToolGateway } from "./script-tool-form-model";
import { toolCatalogQueryKey } from "./tool-catalog-model";

interface ScriptToolDeletionOptions {
  serverId: string;
  id: string;
  gateway: ScriptToolGateway | null;
  enabled: boolean;
}

export function useScriptToolDeletion({
  serverId,
  id,
  gateway,
  enabled,
}: ScriptToolDeletionOptions) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [state, setState] = useState({ pending: false, error: null as string | null });
  const mounted = useRef(true);
  const inFlight = useRef(false);
  const runtime = useRef({ gateway, enabled });
  useEffect(() => {
    runtime.current = { gateway, enabled };
  }, [gateway, enabled]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const deleteTool = useCallback(async () => {
    const snapshot = runtime.current;
    if (!mounted.current || inFlight.current || !snapshot.enabled || !snapshot.gateway) return;
    const isCurrent = () => mounted.current && runtime.current === snapshot;
    inFlight.current = true;
    setState({ pending: true, error: null });
    try {
      const payload = await snapshot.gateway.inspectCliTool(id);
      if (!isCurrent()) return;
      if (payload.error) throw new Error(payload.error);
      if (!payload.tool || payload.tool.id !== id || !payload.version) {
        throw new Error(t("settings.host.tools.script.notFound"));
      }
      const confirmed = await confirmDialog({
        title: t("settings.host.tools.script.delete"),
        message: t("settings.host.tools.script.deleteConfirm", { id }),
        confirmLabel: t("settings.host.tools.script.delete"),
        cancelLabel: t("settings.host.tools.script.cancel"),
        destructive: true,
      });
      if (!confirmed || !isCurrent()) return;
      const result = await snapshot.gateway.deleteCliTool(id, payload.version);
      if (result.error) throw new Error(result.error);
      // Refresh the mutation's Host even when the user has left this row.
      await queryClient.invalidateQueries({
        queryKey: toolCatalogQueryKey(serverId),
        exact: true,
      });
    } catch (error) {
      if (isCurrent()) {
        setState({
          pending: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    } finally {
      inFlight.current = false;
      if (mounted.current) setState((previous) => ({ ...previous, pending: false }));
    }
  }, [id, queryClient, serverId, t]);

  return { ...state, deleteTool };
}
