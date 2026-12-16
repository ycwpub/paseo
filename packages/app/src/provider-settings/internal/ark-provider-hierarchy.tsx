import { useCallback, useMemo, useState } from "react";
import { Text, View, useWindowDimensions } from "react-native";
import type { ArkAgent, ArkConnection, ArkConnectionResult } from "@getpaseo/protocol/ark-models";
import { normalizeArkConnection } from "@getpaseo/protocol/ark-model-normalization";
import { Button } from "@/components/ui/button";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { ArkProviderSheet } from "./ark-provider-sheet";
import { ArkModelSheet } from "./ark-model-sheet";
import { ArkModelIdentity } from "./ark-model-identity";
import { ArkAgentSheet } from "./ark-agent-sheet";
import { ArkAgentList } from "./ark-agent-list";
import { ManagedModelRow } from "./managed-model-actions";
import { managementStyles } from "./management-styles";
import type { ProviderSheetFrame } from "./sheet-frame";

type Page =
  | { kind: "provider" }
  | { kind: "model"; id?: string }
  | { kind: "agent"; modelId: string; agent?: ArkAgent };
export function ArkProviderHierarchy({
  serverId,
  connection: initial,
  onClose,
  onSaved,
  frame,
  startModel,
  modelId,
}: {
  serverId: string;
  connection?: ArkConnection;
  onClose: () => void;
  onSaved?: (result: ArkConnectionResult) => void;
  frame?: ProviderSheetFrame;
  startModel?: boolean;
  modelId?: string;
}) {
  const [snapshot, setConnection] = useState(initial);
  const { height } = useWindowDimensions();
  const { config } = useDaemonConfig(serverId);
  const connection = snapshot ? (config?.arkConnections[snapshot.id] ?? snapshot) : undefined;
  const [page, setPage] = useState<Page>(
    startModel ? { kind: "model", id: modelId } : { kind: "provider" },
  );
  const backProvider = useCallback(() => setPage({ kind: "provider" }), []);
  const addModel = useCallback(() => setPage({ kind: "model" }), []);
  const openModel = useCallback((id: string) => setPage({ kind: "model", id }), []);
  const openAgent = useCallback(
    (agent?: ArkAgent) => {
      if (page.kind === "model" && page.id) setPage({ kind: "agent", modelId: page.id, agent });
    },
    [page],
  );
  const backModel = useCallback(() => {
    if (page.kind === "agent") setPage({ kind: "model", id: page.modelId });
  }, [page]);
  const saved = useCallback(
    (result: ArkConnectionResult) => {
      const next = result.connectionId ? result.connections[result.connectionId] : undefined;
      if (!next) return;
      setConnection(next);
      onSaved?.(result);
      if (page.kind === "agent") setPage({ kind: "model", id: page.modelId });
      else if (page.kind === "model") {
        const id =
          page.id ?? Object.keys(next.models ?? {}).find((key) => !connection?.models?.[key]);
        setPage(id ? { kind: "model", id } : { kind: "provider" });
      }
    },
    [page, connection, onSaved],
  );
  const updated = useCallback((result: ArkConnectionResult) => {
    if (result.connectionId && result.connections[result.connectionId])
      setConnection(result.connections[result.connectionId]);
  }, []);
  const pageFrame = useMemo(
    () => ({
      ...frame,
      desktopHeight: frame?.desktopHeight ?? Math.round(height * 0.85),
      returns: true,
    }),
    [frame, height],
  );
  let selectedModelId: string | undefined;
  if (page.kind === "agent") selectedModelId = page.modelId;
  if (page.kind === "model") selectedModelId = page.id;
  if (connection && selectedModelId && !normalizeArkConnection(connection).models[selectedModelId])
    return (
      <View style={managementStyles.body}>
        <Text>此模型已被删除，请返回提供方。</Text>
        <Button onPress={backProvider}>返回提供方</Button>
      </View>
    );
  if (connection && page.kind === "agent")
    return (
      <ArkAgentSheet
        serverId={serverId}
        connection={connection}
        modelId={page.modelId}
        agent={page.agent}
        onClose={backModel}
        onSaved={saved}
        frame={pageFrame}
      />
    );
  if (connection && page.kind === "model")
    return (
      <ArkModelSheet
        serverId={serverId}
        connection={connection}
        modelId={page.id}
        visible
        onClose={backProvider}
        onSaved={saved}
        frame={pageFrame}
      >
        {page.id ? (
          <ArkAgentList
            serverId={serverId}
            connection={connection}
            modelId={page.id}
            onEdit={openAgent}
            onSaved={updated}
          />
        ) : (
          <Text>保存模型后可添加 Agent。</Text>
        )}
      </ArkModelSheet>
    );
  return (
    <ArkProviderSheet
      serverId={serverId}
      connection={connection}
      visible
      onClose={onClose}
      onSaved={saved}
      frame={pageFrame}
    >
      {connection ? (
        <View style={managementStyles.body}>
          <Text>模型列表</Text>
          <Button variant="outline" onPress={addModel} testID={`ark-add-model-${connection.id}`}>
            新建模型
          </Button>
          {Object.entries(normalizeArkConnection(connection).models).map(([id, model]) => (
            <HierarchyModelRow
              key={id}
              serverId={serverId}
              connection={connection}
              id={id}
              model={model}
              onEdit={openModel}
            />
          ))}
          {!Object.keys(connection.models ?? {}).length ? <Text>暂无模型</Text> : null}
        </View>
      ) : (
        <Text>保存提供方后可添加模型。</Text>
      )}
    </ArkProviderSheet>
  );
}
function HierarchyModelRow({
  serverId,
  connection,
  id,
  model,
  onEdit,
}: {
  serverId: string;
  connection: ArkConnection;
  id: string;
  model: { name?: string; endpoint: string; metadata?: { model?: string } };
  onEdit: (id: string) => void;
}) {
  const edit = useCallback(() => onEdit(id), [onEdit, id]);
  return (
    <ManagedModelRow
      serverId={serverId}
      provider={connection.id}
      arkProvider
      id={id}
      label={model.name ?? model.metadata?.model ?? model.endpoint}
      endpoint={model.endpoint}
      onEdit={edit}
    >
      <ArkModelIdentity id={id} model={model} />
    </ManagedModelRow>
  );
}
