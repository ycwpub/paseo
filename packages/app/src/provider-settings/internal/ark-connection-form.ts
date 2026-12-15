import { useCallback, useContext, useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import type { ArkConnection, ArkConnectionResult } from "@getpaseo/protocol/ark-models";
import { ArkOperationContext, useModelManagement } from "./model-management-state";
import type { ArkFormStore } from "./ark-form-store";
import { createArkProviderForm } from "./ark-provider-form";
import { createArkModelForm } from "./ark-model-form";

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
  if (/identity.*conflict/i.test(message)) return "arkConnections.errors.identityConflict";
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

function useArkForm<Values>(
  serverId: string,
  createForm: () => ArkFormStore<Values>,
  onSaved: (result: ArkConnectionResult, refreshFailed?: boolean) => void,
) {
  const { t } = useTranslation();
  const { manageArk, supported } = useModelManagement(serverId);
  const operationScope = useContext(ArkOperationContext);
  const [form] = useState(createForm);
  const state = useSyncExternalStore(form.subscribe, form.getState, form.getState);
  useEffect(() => () => form.close(), [form]);
  const run = useCallback(
    async (action: "check" | "test" | "save") => {
      operationScope?.change(1);
      try {
        await form.run(
          action,
          (operation, input, expectedConnection) =>
            manageArk({ action: operation, connection: input, expectedConnection }),
          (result) => {
            if ("refreshFailed" in result && result.refreshFailed) onSaved(result, true);
            else onSaved(result);
          },
          t,
          arkOperationErrorKey,
        );
      } finally {
        operationScope?.change(-1);
      }
    },
    [form, manageArk, onSaved, operationScope, t],
  );
  return {
    ...state,
    change: form.change,
    close: form.close,
    run,
    supported,
  };
}

export function useArkProviderForm({
  serverId,
  connection,
  onSaved,
}: {
  serverId: string;
  visible: boolean;
  connection?: ArkConnection;
  onSaved: (result: ArkConnectionResult, refreshFailed?: boolean) => void;
}) {
  return useArkForm(serverId, () => createArkProviderForm(connection), onSaved);
}

export function useArkModelForm({
  serverId,
  connection,
  modelId,
  onSaved,
}: {
  serverId: string;
  visible: boolean;
  connection: ArkConnection;
  modelId?: string;
  onSaved: (result: ArkConnectionResult, refreshFailed?: boolean) => void;
}) {
  return useArkForm(serverId, () => createArkModelForm(connection, modelId), onSaved);
}
