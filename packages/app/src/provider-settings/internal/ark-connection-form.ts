import { useCallback, useContext, useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import type { ArkAgent, ArkConnection, ArkConnectionResult } from "@getpaseo/protocol/ark-models";
import { useHostFeature } from "@/runtime/host-features";
import { createArkAgentForm } from "./ark-agent-form";
import { ArkOperationContext, useModelManagement } from "./model-management-state";
import type { ArkAction, ArkFormStore } from "./ark-form-store";
import { createArkProviderForm } from "./ark-provider-form";
import { createArkModelForm } from "./ark-model-form";

export function arkOperationErrorKey(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (
    /^(请先安装模型代理|代理正在安装|接入模型失败|此模型尚未接入|协议不匹配|方舟 Messages 协议|未安装 .+ CLI|默认连接同步仅支持)/.test(
      message,
    )
  )
    return message;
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

function useArkForm<Values extends object>(
  serverId: string,
  createForm: () => ArkFormStore<Values>,
  onSaved: (result: ArkConnectionResult, refreshFailed?: boolean) => void,
  target?: "provider" | "model" | "agent",
  modelId?: string,
) {
  const { t } = useTranslation();
  const { manageArk, supported } = useModelManagement(serverId);
  const scoped = useHostFeature(serverId, "modelAgentSettings");
  const operationScope = useContext(ArkOperationContext);
  const [form] = useState(createForm);
  const state = useSyncExternalStore(form.subscribe, form.getState, form.getState);
  useEffect(() => () => form.close(), [form]);
  const run = useCallback(
    async (action: ArkAction, makeDefault?: boolean) => {
      const endpoint = "endpoint" in state.values ? state.values.endpoint : undefined;
      operationScope?.change(1);
      try {
        await form.run(
          action,
          (operation, input, expectedConnection) =>
            manageArk({
              action: operation,
              connection: input,
              expectedConnection,
              ...(action === "profile" ? { makeDefault } : {}),
              ...(scoped
                ? {
                    target,
                    modelId:
                      modelId ??
                      (target === "model"
                        ? Object.keys(input.models ?? {}).find(
                            (id) => input.models![id].endpoint === endpoint,
                          )
                        : undefined),
                    ...(target === "agent" && "agent" in state.values
                      ? { agent: state.values.agent as ArkAgent }
                      : {}),
                  }
                : {}),
            }),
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
    [form, manageArk, onSaved, operationScope, t, scoped, target, modelId, state.values],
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
  return useArkForm(serverId, () => createArkProviderForm(connection), onSaved, "provider");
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
  return useArkForm(
    serverId,
    () => createArkModelForm(connection, modelId),
    onSaved,
    "model",
    modelId,
  );
}

export function useArkAgentForm(
  serverId: string,
  connection: ArkConnection,
  modelId: string,
  agent: ArkAgent | undefined,
  onSaved: (result: ArkConnectionResult) => void,
) {
  return useArkForm(
    serverId,
    () => createArkAgentForm(connection, modelId, agent),
    onSaved,
    "agent",
    modelId,
  );
}
