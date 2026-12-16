import { useCallback, useMemo } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import {
  ARK_AGENTS,
  type ArkAgent,
  type ArkConnection,
  type ArkConnectionResult,
} from "@getpaseo/protocol/ark-models";
import { ArkEditorFrame, type ArkEditorPresentation } from "./ark-editor-frame";
import { Button } from "@/components/ui/button";
import { CheckboxRow } from "@/components/ui/checkbox";
import { SelectField } from "@/components/ui/select-field";
import { useHostFeature } from "@/runtime/host-features";
import { useArkAgentForm } from "./ark-connection-form";
import { ArkDiagnostic } from "./ark-diagnostic";
import { ModelProxyFields } from "./model-proxy-fields";
import { managementStyles } from "./management-styles";
import { ModelManagementUpgrade } from "./model-management-capability";
import type { ProviderSheetFrame } from "./sheet-frame";
import { ArkAgentLauncher } from "./ark-agent-launcher";

export function ArkAgentSheet(props: {
  serverId: string;
  connection: ArkConnection;
  modelId: string;
  agent?: ArkAgent;
  onClose: () => void;
  onSaved: (result: ArkConnectionResult) => void;
  frame?: ProviderSheetFrame;
  presentation?: ArkEditorPresentation;
}) {
  const supported = useHostFeature(props.serverId, "modelAgentSettings");
  return supported ? (
    <ArkAgentEditor
      key={`${props.connection.id}:${props.modelId}:${props.agent ?? "new"}`}
      {...props}
    />
  ) : (
    <ModelManagementUpgrade />
  );
}

function ArkAgentEditor({
  serverId,
  connection,
  modelId,
  agent,
  onClose,
  onSaved,
  frame,
  presentation,
}: Parameters<typeof ArkAgentSheet>[0]) {
  const { t } = useTranslation();
  const form = useArkAgentForm(serverId, connection, modelId, agent, onSaved);
  const routing = useHostFeature(serverId, "modelGatewayRouting");
  const { values, change, busy, fieldErrors, diagnostic, error, run, close } = form;
  const back = useCallback(() => {
    close();
    onClose();
  }, [close, onClose]);
  const header = useMemo(
    () => ({
      title: agent ? "编辑 Agent" : "新建 Agent",
      back: { onPress: back, accessibilityLabel: t("common.back") },
    }),
    [agent, back, t],
  );
  const options = useMemo(
    () =>
      ARK_AGENTS.filter(
        (candidate) =>
          candidate === agent || !connection.models?.[modelId]?.agents?.includes(candidate),
      ).map((value) => ({ id: value, value, label: value })),
    [connection, modelId, agent],
  );
  const display = useMemo(() => ({ label: values.agent }), [values.agent]);
  const setAgent = useCallback((value: ArkAgent) => change("agent", value), [change]);
  const terminal = useCallback(
    () => change("addTerminal", !values.addTerminal),
    [change, values.addTerminal],
  );
  const check = useCallback(() => {
    void run(routing ? "test" : "check");
  }, [run, routing]);
  const save = useCallback(() => {
    void run("save");
  }, [run]);
  return (
    <ArkEditorFrame
      presentation={presentation}
      sectionTitle="Agent 配置"
      visible
      onClose={back}
      header={header}
      showCloseButton={false}
      desktopMaxWidth={720}
      desktopHeight={frame?.desktopHeight}
      snapPoints={frame?.snapPoints ?? ["65%", "92%"]}
      testID="ark-agent-sheet"
    >
      <View style={managementStyles.body}>
        <Text>
          {connection.providerName ?? connection.id} /{" "}
          {connection.models?.[modelId].name ?? modelId}
        </Text>
        <SelectField
          value={values.agent}
          selectedDisplay={display}
          options={options}
          onChange={setAgent}
          disabled={Boolean(agent) || busy === "save"}
          title="Agent"
          label="Agent"
          placeholder="选择 Agent"
          emptyText="没有可添加的 Agent"
          testID="ark-agent-type"
        />
        {fieldErrors.agent ? (
          <Text accessibilityRole="alert">此模型已绑定该 Agent，请编辑已有配置。</Text>
        ) : null}
        <ModelProxyFields
          values={values}
          change={change}
          disabled={busy === "save"}
          serverId={serverId}
        />
        {fieldErrors.proxyUrl || fieldErrors.proxyModels || fieldErrors.agentSettings ? (
          <Text accessibilityRole="alert">请检查代理地址、环境变量名称和模型映射。</Text>
        ) : null}
        <CheckboxRow
          checked={values.addTerminal}
          onToggle={terminal}
          disabled={busy === "save"}
          accessibilityLabel="为此 Agent 添加终端配置"
          testID="ark-terminal"
        >
          <Text>为此 Agent 添加终端配置</Text>
        </CheckboxRow>
        <View style={managementStyles.actions}>
          <Button variant="outline" onPress={check} disabled={busy !== null} testID="ark-check">
            {routing ? "测试连接" : t("arkConnections.check")}
          </Button>
          <Button
            onPress={save}
            disabled={busy !== null}
            loading={busy === "save"}
            testID="ark-save"
          >
            {t("arkConnections.save")}
          </Button>
        </View>
        {error ? (
          <Text accessibilityRole="alert" testID="ark-error">
            {error}
          </Text>
        ) : null}
        {diagnostic ? <ArkDiagnostic diagnostic={diagnostic} /> : null}
        <ArkAgentLauncher
          serverId={serverId}
          agent={values.agent}
          busy={busy}
          run={run}
          profilePath={form.profilePath}
        />
      </View>
    </ArkEditorFrame>
  );
}
