import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  ARK_DEFAULT_BASE_URL,
  ARK_DEFAULT_WIRE_API,
  ArkConnectionInputSchema,
  type ArkAgent,
  type ArkConnection,
  type ArkConnectionDiagnostic,
  type ArkConnectionResult,
  type WireApi,
} from "@getpaseo/protocol/ark-models";
import { daemonConfigQueryKey } from "@/data/daemon-config";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";

export interface ArkFormValues {
  endpoint: string;
  api_key: string;
  base_url: string;
  wire_api: WireApi;
  agents: ArkAgent[];
  addTerminal: boolean;
  name: string;
  contextWindow: string;
}

function parseArkForm(values: ArkFormValues, connection?: ArkConnection) {
  const sameModelIdentity =
    connection?.endpoint === values.endpoint &&
    connection.base_url === values.base_url &&
    connection.wire_api === values.wire_api;
  return ArkConnectionInputSchema.safeParse({
    ...values,
    id: connection?.id,
    metadata: sameModelIdentity ? connection?.metadata : undefined,
    name: values.name || undefined,
    contextWindow: values.contextWindow ? Number(values.contextWindow) : undefined,
  });
}

export function arkOperationErrorKey(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (
    error !== null &&
    typeof error === "object" &&
    "code" in error &&
    error.code === "DAEMON_REQUEST_TIMEOUT"
  )
    return "arkConnections.errors.unsupported";
  if (
    /unknown.*(message|request)|unsupported|not supported|update.*host|timed?\s*out|timeout|no response to ark_connection_request/i.test(
      message,
    )
  )
    return "arkConnections.errors.unsupported";
  if (/API Key environment variable|credential/i.test(message))
    return "arkConnections.errors.credential";
  if (/Agent CLI unavailable/i.test(message)) return "arkConnections.errors.agent";
  if (/changed while testing|changed on disk|owned by another/i.test(message))
    return "arkConnections.errors.conflict";
  if (/401|403|unauthorized|forbidden/i.test(message)) return "arkConnections.errors.auth";
  return "arkConnections.errors.failed";
}

export function arkWarningKey(warning: string): string {
  if (/runtime.*verified separately|native tool execution/i.test(warning))
    return "arkConnections.runtimeUnverified";
  if (/128[,.]?000|conservative.*budget/i.test(warning)) return "arkConnections.contextWarning";
  return "arkConnections.otherWarning";
}

export function useArkConnectionForm({
  serverId,
  visible,
  connection,
  onSaved,
}: {
  serverId: string;
  visible: boolean;
  connection?: ArkConnection;
  onSaved: (result: ArkConnectionResult, refreshFailed?: boolean) => void;
}) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const queryClient = useQueryClient();
  const { refresh } = useProvidersSnapshot(serverId);
  const [values, setValues] = useState<ArkFormValues>(() => ({
    endpoint: connection?.endpoint ?? "",
    api_key: connection?.api_key ?? "",
    base_url: connection?.base_url ?? ARK_DEFAULT_BASE_URL,
    wire_api: connection?.wire_api ?? ARK_DEFAULT_WIRE_API,
    agents: connection?.agents ?? ["codex"],
    addTerminal: connection?.addTerminal ?? false,
    name: connection?.name ?? "",
    contextWindow: connection?.contextWindow?.toString() ?? "",
  }));
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<keyof ArkFormValues, string>>>({});
  const [error, setError] = useState<string | null>(null);
  const [diagnostic, setDiagnostic] = useState<ArkConnectionDiagnostic | null>(null);
  const [busy, setBusy] = useState<"check" | "test" | "save" | null>(null);
  const lifetime = useRef({ active: visible, revision: 0, pending: false });

  useEffect(() => {
    const current = lifetime.current;
    current.active = visible;
    return () => {
      current.active = false;
      current.revision += 1;
      current.pending = false;
    };
  }, [visible, serverId]);

  const invalidate = useCallback(() => {
    lifetime.current.revision += 1;
    setDiagnostic(null);
    setError(null);
    setFieldErrors({});
  }, []);
  const change = useCallback(
    <K extends keyof ArkFormValues>(key: K, value: ArkFormValues[K]) => {
      invalidate();
      setValues((current) => ({ ...current, [key]: value }));
    },
    [invalidate],
  );
  const close = useCallback(() => {
    lifetime.current.active = false;
    lifetime.current.revision += 1;
    lifetime.current.pending = false;
  }, []);

  const run = useCallback(
    async (action: "check" | "test" | "save") => {
      if (!lifetime.current.active || lifetime.current.pending) return;
      const parsed = parseArkForm(values, connection);
      if (!parsed.success) {
        const errors: Partial<Record<keyof ArkFormValues, string>> = {};
        for (const issue of parsed.error.issues) {
          const field = issue.path[0] as keyof ArkFormValues;
          errors[field] = t(`arkConnections.validation.${field}`);
        }
        setFieldErrors(errors);
        return;
      }
      if (!client || !connected) {
        setError(t("arkConnections.errors.disconnected"));
        return;
      }
      if (typeof client.manageArkConnection !== "function") {
        setError(t("arkConnections.errors.unsupported"));
        return;
      }
      const revision = ++lifetime.current.revision;
      const current = () => lifetime.current.active && lifetime.current.revision === revision;
      lifetime.current.pending = true;
      setBusy(action);
      setError(null);
      setFieldErrors({});
      setDiagnostic(null);
      try {
        const result = await client.manageArkConnection({ action, connection: parsed.data });
        // A completed mutation must refresh the host even if its sheet was dismissed.
        if (action === "save" && result.saved) {
          const refreshed = await Promise.allSettled([
            queryClient.invalidateQueries({ queryKey: daemonConfigQueryKey(serverId) }),
            refresh(),
          ]);
          if (!current()) return;
          setDiagnostic(result.diagnostic ?? null);
          if (refreshed.some((entry) => entry.status === "rejected")) {
            onSaved(result, true);
          } else {
            onSaved(result);
          }
        } else if (current()) {
          setDiagnostic(result.diagnostic ?? null);
          if (action === "save") setError(t("arkConnections.errors.notSaved"));
        }
      } catch (failure) {
        if (current()) setError(t(arkOperationErrorKey(failure)));
      } finally {
        if (lifetime.current.active) {
          lifetime.current.pending = false;
          setBusy(null);
        }
      }
    },
    [client, connected, connection, onSaved, queryClient, refresh, serverId, t, values],
  );

  return { values, change, fieldErrors, error, diagnostic, busy, run, close };
}
