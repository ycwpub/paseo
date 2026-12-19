/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- The runtime form binds each input directly to the editable install path state. */
import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { SettingsCard } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import type { ModelGatewayInstallation } from "@getpaseo/protocol/model-gateway";
import type { ModelAggregatorStatus } from "@getpaseo/protocol/model-aggregator";
import type { AggregatorHostController } from "./model-aggregator-host";
import { useAggregatorStyles } from "./model-aggregator-host";

type PathKey = "python" | "venv" | "litellm";

const emptyPaths = { python: "", venv: "", litellm: "" };
const pathFields: Array<{ component: PathKey; label: string; testID: string }> = [
  { component: "python", label: "Python 路径", testID: "agg-conversion-python" },
  { component: "venv", label: "venv 路径", testID: "agg-conversion-venv" },
  { component: "litellm", label: "LiteLLM 路径", testID: "agg-conversion-litellm" },
];
const componentLabels = {
  python: "Python",
  venv: "venv",
  litellm: "LiteLLM",
  installer: "安装工具 / 依赖",
};
const operationLabels = {
  reuse: "复用",
  download: "下载",
  create: "创建",
  install: "安装",
  upgrade: "升级",
};
const pipOperationLabels = {
  reuse: "复用",
  create: "随 venv 创建",
  bootstrap: "自动引导",
  unavailable: "不可用",
};

function runtimeStateText(runtime: ModelAggregatorStatus["conversionRuntime"] | undefined): string {
  if (!runtime) return "正在读取协议转换运行环境…";
  if (runtime.state === "installing") return "正在安装协议转换运行环境…";
  if (runtime.state === "failed") return runtime.error ?? "协议转换运行环境安装失败";
  if (runtime.state === "ready") return "协议转换运行环境已就绪";
  return "尚未检测到可用的 Python、venv 与 LiteLLM，请检查环境并确认安装。";
}

export function ProtocolConversionRuntimePanel({ host }: { host: AggregatorHostController }) {
  const styles = useAggregatorStyles();
  const runtime = host.status?.conversionRuntime;
  const [paths, setPaths] = useState(emptyPaths);
  const touched = useRef<Record<PathKey, boolean>>({
    python: false,
    venv: false,
    litellm: false,
  });
  const [installation, setInstallation] = useState<ModelGatewayInstallation | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    const seeded = runtime?.paths;
    if (!seeded) return;
    setPaths((current) => ({
      python: touched.current.python ? current.python : seeded.python,
      venv: touched.current.venv ? current.venv : seeded.venv,
      litellm: touched.current.litellm ? current.litellm : seeded.litellm,
    }));
  }, [runtime?.paths]);

  const updatePath = useCallback((component: PathKey, value: string) => {
    touched.current[component] = true;
    setPaths((current) => ({ ...current, [component]: value }));
    setInstallation(null);
    setFeedback(null);
  }, []);

  const check = useCallback(async () => {
    setFeedback(null);
    setInstallation(null);
    const incoming: Partial<typeof emptyPaths> = {};
    for (const key of ["python", "venv", "litellm"] as const) {
      const value = paths[key].trim();
      if (value) incoming[key] = value;
    }
    const result = await host.act(
      {
        type: "inspectConversionRuntime",
        ...(Object.keys(incoming).length ? { paths: incoming } : {}),
      },
      "conversionInspect",
    );
    if (!result.ok) {
      setFeedback(result.error ?? "检查协议转换运行环境失败。");
      return;
    }
    const plan = result.status?.conversionRuntime?.installation ?? null;
    setInstallation(plan);
    if (plan) {
      touched.current = { python: false, venv: false, litellm: false };
      setPaths(plan.paths);
      const needsInstall = plan.items.some((item) => item.operation !== "reuse");
      let message = "检查完成；请根据提示修正环境后重新检查。";
      if (plan.canInstall) {
        message = needsInstall
          ? "检查完成，请确认安装计划后点击“确认安装”。"
          : "检查完成：已有 Python、venv 与 LiteLLM 可直接复用，无需安装。";
      }
      setFeedback(message);
    }
  }, [host, paths]);

  const install = useCallback(async () => {
    if (!installation?.confirmationId || !installation.canInstall) return;
    setFeedback(null);
    const result = await host.act(
      {
        type: "installConversionRuntime",
        paths: installation.paths,
        confirmationId: installation.confirmationId,
      },
      "conversionInstall",
    );
    if (!result.ok) {
      setFeedback(result.error ?? "安装协议转换运行环境失败。");
      return;
    }
    setInstallation({ ...installation, canInstall: false });
    setFeedback("已开始安装 Python、venv 与 LiteLLM，请等待状态更新。");
  }, [host, installation]);

  const cancel = useCallback(() => {
    setInstallation(null);
    setFeedback(null);
  }, []);

  const busy = host.busyKey === "conversionInspect" || host.busyKey === "conversionInstall";
  const installing = runtime?.state === "installing";
  const disabled = busy || installing;
  const canInstallPlan = Boolean(installation?.canInstall && installation.confirmationId);

  return (
    <SettingsCard>
      <View testID="agg-conversion-runtime">
        <Text style={styles.cardTitle}>协议转换（按需安装 LiteLLM）</Text>
        <Text style={styles.hint}>
          协议转换与模型聚合代理共用监听端口：下游目标 Wire API
          数组包含入站协议时直接透传，不包含时交给本机按需安装的 LiteLLM 转换请求体、响应 JSON 与
          SSE 流。优先复用本机 Python、venv 与 LiteLLM；不存在时先检查环境，确认后下载安装，不随
          Paseo 内置。
        </Text>
        <Text
          style={runtime?.state === "ready" ? styles.feedbackOk : styles.hint}
          testID="agg-conversion-state"
        >
          {runtimeStateText(runtime)}
        </Text>
        <View style={styles.field}>
          {pathFields.map(({ component, label, testID }) => (
            <Field key={component} label={label}>
              <FormTextInput
                value={paths[component]}
                onChangeText={(value) => updatePath(component, value)}
                editable={!disabled}
                monospace
                autoCapitalize="none"
                autoCorrect={false}
                testID={testID}
              />
            </Field>
          ))}
        </View>
        <Text style={styles.hint}>
          已填入当前生效路径；留空使用目标主机默认路径，支持 ~/，检查环境不会下载或安装。
        </Text>
        {installation ? (
          <View testID="agg-conversion-plan">
            <Text style={styles.label}>安装计划</Text>
            {pathFields.map(({ component, label }) => (
              <Text key={component} style={styles.mono} selectable>
                最终{label}：{installation.paths[component]}
              </Text>
            ))}
            {installation.pythonVersion ? (
              <Text style={styles.hint}>Python 版本：{installation.pythonVersion}</Text>
            ) : null}
            {installation.pip ? (
              <View>
                <Text style={styles.hint}>
                  pip · {pipOperationLabels[installation.pip.operation]}
                  {installation.pip.version ? ` · ${installation.pip.version}` : ""}
                </Text>
                {installation.pip.error ? (
                  <Text style={styles.issue}>{installation.pip.error}</Text>
                ) : null}
              </View>
            ) : null}
            {installation.items.map((item) => (
              <View key={`${item.component}:${item.operation}:${item.path}:${item.version}`}>
                <Text style={styles.hint}>
                  {componentLabels[item.component]} · {operationLabels[item.operation]}
                  {item.version ? ` · ${item.version}` : ""}
                </Text>
                <Text style={styles.mono} selectable>
                  {item.path}
                </Text>
                {item.error ? <Text style={styles.issue}>{item.error}</Text> : null}
              </View>
            ))}
          </View>
        ) : null}
        <View style={styles.row}>
          <Button
            size="sm"
            disabled={disabled}
            loading={host.busyKey === "conversionInspect"}
            onPress={() => void check()}
            testID="agg-conversion-check"
          >
            {host.busyKey === "conversionInspect" ? "检查中…" : "检查环境"}
          </Button>
          {installation ? (
            <>
              <Button
                size="sm"
                disabled={disabled || !canInstallPlan}
                loading={host.busyKey === "conversionInstall"}
                onPress={() => void install()}
                testID="agg-conversion-install"
              >
                {host.busyKey === "conversionInstall" ? "安装中…" : "确认安装"}
              </Button>
              <Button size="sm" variant="outline" disabled={disabled} onPress={cancel}>
                取消
              </Button>
            </>
          ) : null}
        </View>
        {feedback ? <Text style={[styles.feedback, styles.feedbackInfo]}>{feedback}</Text> : null}
      </View>
    </SettingsCard>
  );
}
