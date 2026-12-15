import { useCallback, useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import type { ProcessConfig } from "@getpaseo/protocol/process-management";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { Switch } from "@/components/ui/switch";
import { settingsStyles } from "@/styles/settings";
import {
  openProcessForm,
  type ProcessFormFields,
  type ProcessFormModel,
} from "./process-form-model";
import { processStyles as styles } from "./styles";

const TEXT_FIELDS = [
  ["name", "名称", "例如：本地 API"],
  ["command", "启动指令（Shell 执行）", "例如：npm run start"],
  ["executable", "可执行文件（可选，优先直接执行）", "例如：/usr/bin/node"],
  ["args", "直接执行参数（JSON 字符串数组）", '["server.js"]'],
  ["env", "环境变量引用（JSON 对象）", '{"API_KEY":"SERVICE_API_KEY"}'],
  ["cwd", "工作目录", "主机上的绝对目录"],
  ["port", "监听端口", "1 至 65535"],
  ["healthUrl", "健康检查地址（可选）", "http://127.0.0.1:端口/health"],
  ["startupTimeoutMs", "启动超时（毫秒）", "15000"],
  ["stopTimeoutMs", "停止宽限（毫秒）", "10000"],
  ["stopCommand", "后台服务停止指令（可选）", "前台命令无需填写"],
  ["statusCommand", "后台服务状态指令（可选）", "Ferry 使用内置状态检查"],
] as const satisfies ReadonlyArray<readonly [keyof ProcessFormFields, string, string]>;

function ProcessTextField({
  field,
  model,
  value,
  error,
  busy,
}: {
  field: (typeof TEXT_FIELDS)[number];
  model: ProcessFormModel;
  value: string;
  error?: string;
  busy: boolean;
}) {
  const [key, label, placeholder] = field;
  const change = useCallback((text: string) => model.setField(key, text), [key, model]);
  return (
    <Field label={label} error={error}>
      <FormTextInput
        testID={`process-${key}`}
        accessibilityLabel={label}
        value={value}
        onChangeText={change}
        placeholder={placeholder}
        editable={!busy}
        autoCapitalize="none"
        autoCorrect={false}
      />
    </Field>
  );
}

function formTitle(config: ProcessConfig | undefined, preset: "command" | "ferry") {
  if (config) return "编辑进程";
  return preset === "ferry" ? "接入 Ferry" : "新增进程";
}

export function ProcessForm({
  config,
  preset,
  busy,
  autoStartSupported,
  ferryCapabilities,
  onSave,
  onCancel,
}: {
  config?: ProcessConfig;
  preset: "command" | "ferry";
  busy: boolean;
  autoStartSupported: boolean;
  ferryCapabilities?: { autoStart: boolean; autoRestart: boolean; recoveryPolicy: string };
  onSave: (config: ProcessConfig) => Promise<void>;
  onCancel: () => void;
}) {
  const [model] = useState(() => openProcessForm(config, preset));
  const state = useSyncExternalStore(model.subscribe, model.getState, model.getState);
  const [error, setError] = useState<string | null>(null);
  const ferry = state.fields.kind === "ferry";
  const canAutoStart =
    autoStartSupported &&
    (!ferry || (ferryCapabilities?.autoStart === true && Number(state.fields.port) !== 8790));
  const canAutoRestart = !ferry || ferryCapabilities?.autoRestart === true;
  const save = useCallback(async () => {
    setError(null);
    try {
      await onSave(model.getConfig());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [model, onSave]);
  const submit = useCallback(() => {
    void save();
  }, [save]);
  const changeAutoStart = useCallback(
    (value: boolean) => model.setField("autoStart", value),
    [model],
  );
  const changeAutoRestart = useCallback(
    (value: boolean) => model.setField("autoRestart", value),
    [model],
  );
  return (
    <View style={settingsStyles.card} testID="process-form">
      <View style={styles.card}>
        <Text style={styles.heading}>{formTitle(config, preset)}</Text>
        <Text style={styles.muted}>
          指令在所选主机执行。保存后可手动启动；已运行的服务需先停止再修改启动配置。
        </Text>
        <Text style={styles.muted}>
          填写可执行文件时直接传入参数，不经过 Shell。环境配置只填写主机变量名，实际值不回传。
        </Text>
        {config && JSON.stringify(config).includes("[REDACTED]") && (
          <Text style={styles.muted}>
            已有凭据已隐藏。保持该字段原样会保留原值；修改时请填写完整新值或改用环境变量引用。
          </Text>
        )}
        {ferry && (
          <Text style={styles.muted}>
            Ferry 的 8790 端口仅观察；启停和登录自启请使用独立空闲端口。
          </Text>
        )}
        {TEXT_FIELDS.map((field) => (
          <ProcessTextField
            key={field[0]}
            field={field}
            model={model}
            value={String(state.fields[field[0]])}
            error={state.errors[field[0]]}
            busy={busy}
          />
        ))}
        <View style={styles.switchRow}>
          <View style={styles.grow}>
            <Text style={styles.text}>登录后自动启动</Text>
            <Text style={styles.muted}>
              {canAutoStart
                ? "手动停止只停止本次运行；开启后下次登录仍会启动。"
                : "当前主机暂不支持系统自启。"}
            </Text>
          </View>
          <Switch
            testID="process-autoStart"
            accessibilityLabel="登录后自动启动"
            value={state.fields.autoStart}
            onValueChange={changeAutoStart}
            disabled={busy || !canAutoStart}
          />
        </View>
        <View style={styles.switchRow}>
          <View style={styles.grow}>
            <Text style={styles.text}>异常自动重启</Text>
            <Text style={styles.muted}>
              {ferry
                ? (ferryCapabilities?.recoveryPolicy ?? "当前主机不支持 Ferry 的自动恢复策略。")
                : "异常退出或健康检查持续失败时恢复；频繁失败会暂停重试。"}
            </Text>
          </View>
          <Switch
            testID="process-autoRestart"
            accessibilityLabel="异常自动重启"
            value={state.fields.autoRestart}
            onValueChange={changeAutoRestart}
            disabled={busy || !canAutoRestart}
          />
        </View>
        {error && (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        )}
        <View style={styles.row}>
          <Button
            testID="process-save"
            disabled={!state.canSave || busy}
            loading={busy}
            onPress={submit}
          >
            保存配置
          </Button>
          <Button testID="process-cancel" variant="outline" disabled={busy} onPress={onCancel}>
            取消
          </Button>
        </View>
      </View>
    </View>
  );
}
