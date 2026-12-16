import { useCallback } from "react";
import { Text, View } from "react-native";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SelectField } from "@/components/ui/select-field";
import { useHostFeature } from "@/runtime/host-features";
import type { ArkProviderValues } from "./ark-provider-form";

const style = { gap: 12 };
const options = [
  { id: "direct", value: "direct" as const, label: "直连（协议需匹配）" },
  { id: "local", value: "local" as const, label: "本机独立 LiteLLM 代理" },
  { id: "external", value: "external" as const, label: "外部模型代理" },
];
interface Props {
  values: Pick<ArkProviderValues, "proxyMode" | "proxyUrl" | "proxyKey" | "proxyModels">;
  change: {
    (key: "proxyMode", value: "direct" | "local" | "external"): void;
    (key: "proxyUrl" | "proxyKey" | "proxyModels", value: string): void;
  };
  disabled: boolean;
  serverId: string;
}
export function ModelProxyFields({ values, change, disabled, serverId }: Props) {
  const supported = useHostFeature(serverId, "modelGateway");
  const routing = useHostFeature(serverId, "modelGatewayRouting");
  const mode = values.proxyMode ?? "direct";
  const onMode = useCallback((value: typeof mode) => change("proxyMode", value), [change]);
  const onUrl = useCallback((value: string) => change("proxyUrl", value), [change]);
  const onKey = useCallback((value: string) => change("proxyKey", value), [change]);
  const onModels = useCallback((value: string) => change("proxyModels", value), [change]);
  const display = options.find((option) => option.value === mode);
  if (!supported) return <Text>升级主机后可配置模型代理。</Text>;
  return (
    <View style={style}>
      <Field label="连接方式">
        <SelectField
          value={mode}
          options={options}
          selectedDisplay={display ?? null}
          onChange={onMode}
          disabled={disabled}
          title="连接方式"
          label="连接方式"
          placeholder="直连"
          emptyText="无结果"
          field={false}
          testID="model-proxy-mode"
        />
      </Field>
      <Text>
        Codex / TRAE 使用 Responses，Claude 使用 Messages，OpenCode 使用 Chat
        Completions。协议不匹配时请选择模型代理。
      </Text>
      {mode === "external" ? (
        <>
          <Field label="代理地址（IP、端口或域名）">
            <FormTextInput
              value={values.proxyUrl ?? ""}
              onChangeText={onUrl}
              editable={!disabled}
              placeholder="http://127.0.0.1:4000/v1"
              testID="model-proxy-url"
            />
          </Field>
          <Field label="代理 API Key 环境变量名">
            <FormTextInput
              value={values.proxyKey ?? ""}
              onChangeText={onKey}
              editable={!disabled}
              placeholder="MODEL_PROXY_API_KEY"
              testID="model-proxy-key"
            />
          </Field>
          <Field label="模型映射（上游模型 ID → 代理模型 ID）">
            <FormTextInput
              value={values.proxyModels ?? "{}"}
              onChangeText={onModels}
              editable={!disabled}
              placeholder='{"my-model":"proxy-model"}'
              testID="model-proxy-models"
            />
          </Field>
        </>
      ) : null}
      {mode === "local" ? (
        <Text>
          {routing
            ? "首次使用请先在“模型代理”中安装通用服务；在此测试或保存会接入当前模型，并保留其他模型路由。"
            : "升级主机后可从当前 Agent 接入本机模型代理。"}
        </Text>
      ) : null}
    </View>
  );
}
