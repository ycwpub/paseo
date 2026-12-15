import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import {
  ARK_AGENTS,
  type ArkAgent,
  type ArkConnection,
  type ArkConnectionResult,
} from "@getpaseo/protocol/ark-models";
import { normalizeArkConnection } from "@getpaseo/protocol/ark-model-normalization";
import { arkAgentSettings } from "@getpaseo/protocol/ark-agent-settings";
import { Button } from "@/components/ui/button";
import { useHostFeature } from "@/runtime/host-features";
import { useModelManagement } from "./model-management-state";
import { ManagementDeleteSheet } from "./management-sheets";
import { managementStyles } from "./management-styles";

export function ArkAgentList({
  serverId,
  connection,
  modelId,
  onEdit,
  onSaved,
  showTitle = true,
}: {
  serverId: string;
  connection: ArkConnection;
  modelId: string;
  onEdit: (agent?: ArkAgent) => void;
  onSaved?: (result: ArkConnectionResult) => void;
  showTitle?: boolean;
}) {
  const supported = useHostFeature(serverId, "modelAgentSettings");
  const model = normalizeArkConnection(connection).models[modelId];
  const add = useCallback(() => onEdit(), [onEdit]);
  if (!model) return null;
  return (
    <View style={managementStyles.body} testID="ark-agent-list">
      {showTitle ? <Text>Agent 列表</Text> : null}
      <Button
        variant="outline"
        onPress={add}
        disabled={!supported || model.agents.length === ARK_AGENTS.length}
        testID="ark-add-agent"
      >
        新建 Agent
      </Button>
      {!supported ? <Text>升级主机后可独立管理 Agent 配置。</Text> : null}
      {!model.agents.length ? <Text>暂无 Agent，请添加后使用此模型。</Text> : null}
      {model.agents.map((agent) => (
        <ArkAgentRow
          key={agent}
          serverId={serverId}
          connection={connection}
          modelId={modelId}
          agent={agent}
          supported={supported}
          onEdit={onEdit}
          onSaved={onSaved}
        />
      ))}
    </View>
  );
}
function ArkAgentRow({
  serverId,
  connection,
  modelId,
  agent,
  supported,
  onEdit,
  onSaved,
}: Parameters<typeof ArkAgentList>[0] & { agent: ArkAgent; supported: boolean }) {
  const { manageArk } = useModelManagement(serverId);
  const [removing, setRemoving] = useState(false);
  const model = normalizeArkConnection(connection).models[modelId];
  const settings = arkAgentSettings(connection, model, agent);
  const edit = useCallback(() => onEdit(agent), [onEdit, agent]);
  const remove = useCallback(() => setRemoving(true), []);
  const close = useCallback(() => setRemoving(false), []);
  const confirm = useCallback(async () => {
    const result = await manageArk({
      action: "remove-agent",
      connectionId: connection.id,
      modelId,
      agent,
      expectedConnection: connection,
    });
    onSaved?.(result);
  }, [manageArk, connection, modelId, agent, onSaved]);
  const target = useMemo(
    () => ({
      label: `解除 ${agent} 与 ${model.name ?? model.endpoint} 的绑定`,
      models: [],
      agents: [agent],
      nativeSupported: false,
      reason: "保留模型及其他 Agent。",
    }),
    [agent, model.name, model.endpoint],
  );
  return (
    <View testID={`ark-agent-row-${agent}`} style={managementStyles.modelRow}>
      <View style={managementStyles.identity}>
        <Text>{agent}</Text>
        <Text>
          连接：{{ direct: "直连", local: "本机代理", external: "外部代理" }[settings.proxy.mode]} ·
          终端：{settings.addTerminal ? "开启" : "关闭"}
        </Text>
      </View>
      <Button
        variant="ghost"
        size="sm"
        onPress={edit}
        disabled={!supported}
        testID={`ark-edit-agent-${agent}`}
      >
        编辑
      </Button>
      <Button
        variant="ghost"
        size="sm"
        onPress={remove}
        disabled={!supported}
        testID={`ark-delete-agent-${agent}`}
      >
        删除
      </Button>
      {removing ? (
        <ManagementDeleteSheet target={target} onClose={close} onDelete={confirm} />
      ) : null}
    </View>
  );
}
