import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { confirmDialog } from "@/utils/confirm-dialog";
import { cliLoginProfilesQueryKey } from "./cli-login-profiles-model";
import type { CliLoginProfileGateway } from "./cli-login-profiles-model";

interface CliLoginProfileDeletionOptions {
  serverId: string;
  id: string;
  gateway: CliLoginProfileGateway | null;
  enabled: boolean;
}

export function useCliLoginProfileDeletion({
  serverId,
  id,
  gateway,
  enabled,
}: CliLoginProfileDeletionOptions) {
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

  const deleteProfile = useCallback(async () => {
    const snapshot = runtime.current;
    if (!mounted.current || inFlight.current || !snapshot.enabled || !snapshot.gateway) return;
    const isCurrent = () => mounted.current && runtime.current === snapshot;
    inFlight.current = true;
    setState({ pending: true, error: null });
    try {
      const confirmed = await confirmDialog({
        title: t("settings.host.tools.cliLogin.delete"),
        message: t("settings.host.tools.cliLogin.deleteConfirm", { id }),
        confirmLabel: t("settings.host.tools.cliLogin.delete"),
        cancelLabel: t("settings.host.tools.cliLogin.cancel"),
        destructive: true,
      });
      if (!confirmed || !isCurrent()) return;
      const result = await snapshot.gateway.deleteCliLoginProfile(id);
      if (result.error) throw new Error(result.error);
      await queryClient.invalidateQueries({
        queryKey: cliLoginProfilesQueryKey(serverId),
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

  return { ...state, deleteProfile };
}
