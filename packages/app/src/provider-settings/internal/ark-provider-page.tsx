import { useCallback, useMemo } from "react";
import { router } from "expo-router";
import { Text, View } from "react-native";
import type { ArkAgent, ArkConnection, ArkConnectionResult } from "@getpaseo/protocol/ark-models";
import { normalizeArkConnection } from "@getpaseo/protocol/ark-model-normalization";
import { SettingsCard, SettingsDetailHeader, SettingsSection } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { ArkAgentList } from "./ark-agent-list";
import { ArkAgentSheet } from "./ark-agent-sheet";
import { ArkModelSheet } from "./ark-model-sheet";
import { ArkModelIdentity } from "./ark-model-identity";
import { ArkProviderSheet } from "./ark-provider-sheet";
import { arkPageParent, buildArkPageRoute, type ArkPage } from "./ark-page-route";
import { ManagedModelRow } from "./managed-model-actions";
import { managementStyles } from "./management-styles";
import {
  ModelManagementUpgrade,
  useModelManagementCapability,
} from "./model-management-capability";
import {
  ArkOperationContext,
  findArkProvider,
  useArkOperationScope,
  useArkProviderSnapshot,
} from "./model-management-state";

const providerPage: ArkPage = { kind: "provider" };

export function ArkProviderPage({
  serverId,
  provider,
  apiPage = providerPage,
}: {
  serverId: string;
  provider: string;
  apiPage?: ArkPage;
}) {
  const { config, isLoading } = useDaemonConfig(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const supported = useModelManagementCapability(serverId);
  const scope = useArkOperationScope();
  const operation = useMemo(
    () => ({ active: scope.active, change: scope.change }),
    [scope.active, scope.change],
  );
  const creating = apiPage.kind === "provider" && apiPage.create;
  const snapshot = useArkProviderSnapshot(
    provider,
    findArkProvider(config?.arkConnections ?? {}, provider),
    scope.active,
  );
  const connection = creating ? undefined : snapshot;
  const connectionId = connection?.id ?? provider;
  const back = useCallback(
    () => router.dismissTo(arkPageParent(serverId, connectionId, apiPage)),
    [serverId, connectionId, apiPage],
  );
  const parent = useMemo(
    () => ({
      label: parentLabel(apiPage, connection),
      onPress: back,
      accessibilityLabel: "返回上一级",
      testID: "ark-page-back",
    }),
    [apiPage, connection, back],
  );
  const saved = useCallback(
    (result: ArkConnectionResult) => {
      const next = result.connectionId ? result.connections[result.connectionId] : undefined;
      if (!next) return;
      router.replace(
        buildArkPageRoute(serverId, next.id, pageAfterSave(apiPage, connection, next)),
      );
    },
    [serverId, apiPage, connection],
  );

  let notice: string | undefined;
  if (!connected) notice = "主机未连接，请连接后编辑配置。";
  else if (isLoading || !config) notice = "正在加载 API 模型提供方…";
  else if (apiPage.kind === "invalid") notice = "页面参数无效，请返回提供方。";
  else if (!creating && !connection) notice = "此 API 模型提供方已被删除，请返回列表。";
  if (connection && missingSelection(connection, apiPage))
    notice = "此模型或 Agent 已被删除，请返回上一级。";
  return (
    <ArkOperationContext.Provider value={operation}>
      <View testID="ark-provider-page">
        <SettingsDetailHeader
          parent={parent}
          title={pageTitle(apiPage, connection)}
          titleTestID="ark-page-title"
        />
        <ArkPageContent
          supported={supported}
          notice={notice}
          serverId={serverId}
          connection={connection}
          page={apiPage}
          onBack={back}
          onSaved={saved}
        />
      </View>
    </ArkOperationContext.Provider>
  );
}

function parentLabel(page: ArkPage, connection?: ArkConnection) {
  if (page.kind === "model") return connection?.providerName ?? connection?.id ?? "API 模型提供方";
  if (page.kind === "agent") return connection?.models?.[page.modelId]?.name ?? page.modelId;
  return "API 模型提供方";
}
function pageTitle(page: ArkPage, connection?: ArkConnection) {
  if (page.kind === "model")
    return page.modelId ? (connection?.models?.[page.modelId]?.name ?? page.modelId) : "新建模型";
  if (page.kind === "agent") return page.agent ? `编辑 ${page.agent}` : "新建 Agent";
  if (page.kind === "invalid") return "API 模型提供方";
  return connection?.providerName ?? connection?.id ?? "新建模型提供方";
}
function missingSelection(connection: ArkConnection, page: ArkPage) {
  if (page.kind !== "model" && page.kind !== "agent") return false;
  if (!page.modelId) return false;
  const model = normalizeArkConnection(connection).models[page.modelId];
  return (
    !model || (page.kind === "agent" && Boolean(page.agent) && !model.agents.includes(page.agent!))
  );
}
function pageAfterSave(
  page: ArkPage,
  previous: ArkConnection | undefined,
  connection: ArkConnection,
): ArkPage {
  if (page.kind === "agent") return { kind: "model", modelId: page.modelId };
  if (page.kind !== "model") return providerPage;
  const modelId =
    page.modelId ?? Object.keys(connection.models ?? {}).find((id) => !previous?.models?.[id]);
  return modelId ? { kind: "model", modelId } : providerPage;
}

function ArkPageContent({
  supported,
  notice,
  serverId,
  connection,
  page,
  onBack,
  onSaved,
}: {
  supported: boolean;
  notice?: string;
  serverId: string;
  connection?: ArkConnection;
  page: ArkPage;
  onBack: () => void;
  onSaved: (result: ArkConnectionResult) => void;
}) {
  if (!supported) return <ModelManagementUpgrade />;
  if (notice)
    return (
      <Text accessibilityRole="alert" testID="ark-page-notice">
        {notice}
      </Text>
    );
  if (connection && page.kind === "agent")
    return (
      <ArkAgentSheet
        serverId={serverId}
        connection={connection}
        modelId={page.modelId}
        agent={page.agent}
        onClose={onBack}
        onSaved={onSaved}
        presentation="page"
      />
    );
  if (connection && page.kind === "model")
    return (
      <>
        <ArkModelSheet
          serverId={serverId}
          connection={connection}
          modelId={page.modelId}
          visible
          onClose={onBack}
          onSaved={onSaved}
          presentation="page"
        />
        <ArkPageAgents serverId={serverId} connection={connection} modelId={page.modelId} />
      </>
    );
  return (
    <>
      <ArkProviderSheet
        serverId={serverId}
        connection={connection}
        visible
        onClose={onBack}
        onSaved={onSaved}
        presentation="page"
      />
      <ArkPageModels serverId={serverId} connection={connection} />
    </>
  );
}

function ArkPageModels({ serverId, connection }: { serverId: string; connection?: ArkConnection }) {
  const add = useCallback(() => {
    if (connection) router.push(buildArkPageRoute(serverId, connection.id, { kind: "model" }));
  }, [serverId, connection]);
  const models = connection ? Object.entries(normalizeArkConnection(connection).models) : [];
  return (
    <SettingsSection title="模型列表" testID="ark-page-models">
      <SettingsCard>
        <View style={managementStyles.body}>
          <Button
            variant="outline"
            onPress={add}
            disabled={!connection}
            testID={`ark-add-model-${connection?.id ?? "new"}`}
          >
            新建模型
          </Button>
          {models.map(([id, model]) => (
            <ArkPageModelRow
              key={id}
              serverId={serverId}
              connection={connection!}
              id={id}
              model={model}
            />
          ))}
          {!models.length ? (
            <Text>{connection ? "暂无模型" : "保存提供方后可添加模型。"}</Text>
          ) : null}
        </View>
      </SettingsCard>
    </SettingsSection>
  );
}
function ArkPageModelRow({
  serverId,
  connection,
  id,
  model,
}: {
  serverId: string;
  connection: ArkConnection;
  id: string;
  model: { name?: string; endpoint: string; metadata?: { model?: string } };
}) {
  const edit = useCallback(
    () => router.push(buildArkPageRoute(serverId, connection.id, { kind: "model", modelId: id })),
    [serverId, connection.id, id],
  );
  return (
    <ManagedModelRow
      serverId={serverId}
      provider={connection.id}
      arkProvider
      id={id}
      label={model.name ?? model.endpoint}
      endpoint={model.endpoint}
      onEdit={edit}
    >
      <ArkModelIdentity id={id} model={model} />
    </ManagedModelRow>
  );
}
function ArkPageAgents({
  serverId,
  connection,
  modelId,
}: {
  serverId: string;
  connection: ArkConnection;
  modelId?: string;
}) {
  const edit = useCallback(
    (agent?: ArkAgent) => {
      if (modelId)
        router.push(buildArkPageRoute(serverId, connection.id, { kind: "agent", modelId, agent }));
    },
    [serverId, connection.id, modelId],
  );
  return (
    <SettingsSection title="Agent 列表" testID="ark-page-agents">
      <SettingsCard>
        {modelId ? (
          <ArkAgentList
            serverId={serverId}
            connection={connection}
            modelId={modelId}
            onEdit={edit}
            showTitle={false}
          />
        ) : (
          <View style={managementStyles.body}>
            <Text>保存模型后可添加 Agent。</Text>
          </View>
        )}
      </SettingsCard>
    </SettingsSection>
  );
}
