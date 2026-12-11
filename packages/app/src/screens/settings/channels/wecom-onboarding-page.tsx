import { useCallback, useState } from "react";
import { Linking, Text, View } from "react-native";
import { SvgXml } from "react-native-svg";
import { StyleSheet } from "react-native-unistyles";
import type { DaemonClient } from "@getpaseo/client";
import type { WecomBotApplication, WecomChannelConfig } from "@getpaseo/protocol/messages";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/alert";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SelectField } from "@/components/ui/select-field";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { settingsStyles } from "@/styles/settings";
import { useWecomOnboarding, useWecomLiveStatus } from "./use-wecom-onboarding";
import {
  canRetryWecomApplication,
  wecomOnboardingTitle,
  type WecomOnboardingState,
  type WecomOnboardingModel,
} from "./wecom-onboarding-model";
import type { LarkChannelDetailNavigation } from "./lark-channel-section";
import type { WecomOnboardingClient } from "./wecom-onboarding-model";

const labels: Record<WecomBotApplication["status"], string> = {
  starting: "正在准备",
  waiting_scan: "等待扫码",
  verifying: "正在验证身份",
  needs_pairing: "等待私聊配对",
  saving: "正在保存配置",
  connecting: "正在连接",
  completed: "申请已完成（历史记录）",
  failed: "申请未完成",
  cancelled: "申请已取消",
  expired: "二维码或配对码已过期",
};

function applicationErrorMessage(application: WecomBotApplication | null): string | null {
  return application?.error ? application.message : null;
}

export function WecomOnboardingPage(props: {
  serverId: string;
  client: DaemonClient;
  config: WecomChannelConfig | null;
  initialApplicationId?: string | null;
  onBack: () => void;
  onContinue: (applicationId: string) => void;
  onDetailNavigationChange?: (navigation: LarkChannelDetailNavigation | null) => void;
  applicationClient?: WecomOnboardingClient;
  managed?: boolean;
}) {
  const { state, model, back, continueLater, qrSvg, qrError } = useWecomOnboarding(props);
  const application = state.application;
  const live = useWecomLiveStatus(
    props.serverId,
    !state.closed && Boolean(application?.saved),
    application?.botId,
    props.managed,
  );
  const refresh = useCallback(() => void model.refresh(), [model]);
  const error = state.error ?? applicationErrorMessage(application) ?? qrError;
  const disabled = state.busy || state.closed;
  return (
    <SettingsSection title={wecomOnboardingTitle(props.config)} testID="wecom-onboarding">
      <View style={styles.content}>
        {!application && !state.closed ? (
          <WecomApplicationForm
            state={state}
            model={model}
            config={props.config}
            initialApplicationId={props.initialApplicationId}
          />
        ) : null}
        {application ? (
          <WecomApplicationProgress
            application={application}
            model={model}
            disabled={disabled}
            qrSvg={qrSvg}
            continueLater={continueLater}
          />
        ) : null}
        {application?.saved ? (
          <Text style={settingsStyles.rowHint}>实时状态：{live.message}</Text>
        ) : null}
        {live.error ? <Alert variant="error" description={live.error} /> : null}
        {error ? <Alert variant="error" description={error} /> : null}
        {state.error && application ? (
          <Button variant="outline" onPress={refresh} disabled={disabled}>
            重新读取此任务
          </Button>
        ) : null}
        {state.closed ? (
          <Alert variant="warning" description="申请页面已关闭或主机身份已变化，请返回后重新打开" />
        ) : null}
        <Button variant="outline" onPress={back}>
          {application?.status === "completed" ? "返回概览" : "取消并返回"}
        </Button>
      </View>
    </SettingsSection>
  );
}

function WecomApplicationForm({
  state,
  model,
  config,
  initialApplicationId,
}: {
  state: WecomOnboardingState;
  model: WecomOnboardingModel;
  config: WecomChannelConfig | null;
  initialApplicationId?: string | null;
}) {
  const [resumeId, setResumeId] = useState(initialApplicationId ?? "");
  const start = useCallback(() => void model.start(), [model]);
  const resume = useCallback(() => void model.resume(resumeId), [model, resumeId]);
  const disabled = state.busy || state.closed;
  const needsChoices =
    !config?.ownerUserId &&
    !(state.existing && config?.provider && (config.cwd || config.projectId));
  return (
    <>
      <Field label="本地备注" hint="仅用于 Paseo，不修改企业微信原生机器人名称">
        <FormTextInput
          initialValue={state.name}
          onChangeText={model.setName}
          editable={!disabled}
          accessibilityLabel="本地备注"
        />
      </Field>
      {needsChoices ? (
        <WecomExecutionChoices state={state} model={model} disabled={disabled} />
      ) : null}
      {!needsChoices ? (
        <WecomApplicationAgentOptions state={state} model={model} disabled={disabled} />
      ) : null}
      {state.existing && !config?.ownerUserId ? (
        <Alert
          variant="warning"
          description="身份配对会替换此机器人在其他设备的连接，请先确认没有其他客户端正在使用"
        />
      ) : null}
      {!config?.ownerUserId ? (
        <Button
          onPress={start}
          disabled={disabled || (!state.existing && !state.catalog.ready)}
          loading={state.busy}
        >
          {state.existing ? "开始身份配对" : "获取授权二维码"}
        </Button>
      ) : null}
      <Field label="续办任务 ID" hint="有效草稿在同一主机、同一管理身份下保留 24 小时">
        <FormTextInput
          initialValue={resumeId}
          onChangeText={setResumeId}
          editable={!disabled}
          accessibilityLabel="续办任务 ID"
        />
      </Field>
      <Button variant="outline" onPress={resume} disabled={disabled || !resumeId.trim()}>
        续办申请
      </Button>
    </>
  );
}

function WecomExecutionChoices({
  state,
  model,
  disabled,
}: {
  state: WecomOnboardingState;
  model: WecomOnboardingModel;
  disabled: boolean;
}) {
  const choices = state.catalog;
  const projectOptions = choices.projects.map((choice) => ({
    id: choice.id,
    label: choice.label,
    value: choice.id,
  }));
  const providerOptions = choices.providers.map((choice) => ({
    id: choice.id,
    label: choice.label,
    value: choice.id,
  }));
  const modelOptions = (
    choices.providers.find((choice) => choice.id === state.provider)?.models ?? []
  ).map((choice) => ({ id: choice.id, label: choice.label, value: choice.id }));
  return (
    <>
      <SelectField
        label="Project"
        value={state.projectId}
        selectedDisplay={state.projectDisplay}
        options={projectOptions}
        onChange={model.setProject}
        placeholder="选择 Project"
        emptyText="此主机暂无 Project"
        loading={!choices.ready}
        disabled={disabled}
      />
      <SelectField
        label="Agent / Provider"
        value={state.provider}
        selectedDisplay={state.providerDisplay}
        options={providerOptions}
        onChange={model.setProvider}
        placeholder="选择 Agent"
        emptyText="此主机暂无可用 Agent"
        loading={!choices.ready}
        disabled={disabled}
      />
      <SelectField
        label="模型"
        value={state.model}
        selectedDisplay={state.modelDisplay}
        options={modelOptions}
        onChange={model.setModel}
        placeholder="选择模型"
        emptyText="此 Agent 暂无可选模型"
        disabled={disabled || !state.provider}
      />
      <WecomApplicationAgentOptions state={state} model={model} disabled={disabled} />
    </>
  );
}

function WecomApplicationAgentOptions({
  state,
  model,
  disabled,
}: {
  state: WecomOnboardingState;
  model: WecomOnboardingModel;
  disabled: boolean;
}) {
  const provider = state.catalog.providers.find((entry) => entry.id === state.provider);
  const selectedModel = provider?.models.find((entry) => entry.id === state.model);
  const defaultOption = { id: "default", value: "", label: "默认" };
  const modes = [
    defaultOption,
    ...(provider?.modes ?? []).map((entry) => ({
      id: entry.id,
      value: entry.id,
      label: entry.label,
    })),
  ];
  const thinking = [
    defaultOption,
    ...(selectedModel?.thinkingOptions ?? []).map((entry) => ({
      id: entry.id,
      value: entry.id,
      label: entry.label,
    })),
  ];
  const modeDisplay = optionDisplay(modes, state.modeId);
  const thinkingDisplay = optionDisplay(thinking, state.thinkingOptionId);
  return (
    <>
      <SelectField
        label="权限级别"
        value={state.modeId ?? ""}
        options={modes}
        selectedDisplay={modeDisplay}
        onChange={model.setMode}
        disabled={disabled || modes.length === 1}
        placeholder="选择权限级别"
        emptyText="暂无可选权限"
      />
      <SelectField
        label="智能等级"
        value={state.thinkingOptionId ?? ""}
        options={thinking}
        selectedDisplay={thinkingDisplay}
        onChange={model.setThinking}
        disabled={disabled || thinking.length === 1}
        placeholder="选择智能等级"
        emptyText="暂无可选智能等级"
      />
    </>
  );
}

function optionDisplay(options: { value: string; label: string }[], value?: string | null) {
  return options.find((entry) => entry.value === (value ?? "")) ?? { label: value ?? "默认" };
}

function WecomApplicationProgress({
  application,
  model,
  disabled,
  qrSvg,
  continueLater,
}: {
  application: WecomBotApplication;
  model: WecomOnboardingModel;
  disabled: boolean;
  qrSvg: string | null;
  continueLater: () => void;
}) {
  const retry = useCallback(() => void model.retry(), [model]);
  return (
    <View style={styles.status} testID="wecom-application-status">
      <Text style={settingsStyles.rowTitle}>{labels[application.status]}</Text>
      <Text style={settingsStyles.rowHint}>任务 ID：{application.id}</Text>
      {application.status === "waiting_scan" && application.qrUrl ? (
        <WecomApplicationQr application={application} qrSvg={qrSvg} />
      ) : null}
      {application.status === "needs_pairing" && application.pairingCode ? (
        <WecomApplicationPairing application={application} />
      ) : null}
      <Text style={settingsStyles.rowHint}>
        {application.saved ? "配置已保存" : "配置尚未保存"}
      </Text>
      {application.ownerUserId ? (
        <Text style={settingsStyles.rowHint}>已验证身份：{application.ownerUserId}</Text>
      ) : null}
      {canRetryWecomApplication(application) ? (
        <Button variant="outline" onPress={retry} disabled={disabled}>
          {application.botId ? "重试此机器人" : "刷新授权二维码"}
        </Button>
      ) : null}
      {application.status !== "completed" ? (
        <Button variant="outline" onPress={continueLater} disabled={disabled}>
          稍后续办
        </Button>
      ) : null}
    </View>
  );
}

function WecomApplicationQr({
  application,
  qrSvg,
}: {
  application: WecomBotApplication;
  qrSvg: string | null;
}) {
  const openQr = useCallback(() => {
    if (application.qrUrl) void Linking.openURL(application.qrUrl).catch(() => {});
  }, [application.qrUrl]);
  return (
    <>
      <View style={styles.qr} testID="wecom-qr">
        {qrSvg ? (
          <SvgXml xml={qrSvg} width={224} height={224} />
        ) : (
          <Text style={settingsStyles.rowHint}>正在生成二维码...</Text>
        )}
      </View>
      <Button variant="outline" onPress={openQr}>
        打开授权链接
      </Button>
      {application.expiresAt ? (
        <Text style={settingsStyles.rowHint}>
          有效期至：{new Date(application.expiresAt).toLocaleTimeString("zh-CN")}
        </Text>
      ) : null}
    </>
  );
}

function WecomApplicationPairing({ application }: { application: WecomBotApplication }) {
  return (
    <>
      <Text selectable style={settingsStyles.rowTitle}>
        {application.pairingCode}
      </Text>
      <Text style={settingsStyles.rowHint}>
        请以要绑定的企业微信账号，向此机器人私聊发送完整配对码，不要引用或附加其他内容
      </Text>
      <Text style={settingsStyles.rowHint}>
        验证后仅允许此人可操作机器人并处理会话审批；这不是企业管理员权限或平台 API 授权
      </Text>
      {application.expiresAt ? (
        <Text style={settingsStyles.rowHint}>
          配对有效期至：{new Date(application.expiresAt).toLocaleTimeString("zh-CN")}
        </Text>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { gap: theme.spacing[4], minWidth: 0, maxWidth: "100%" },
  status: { gap: theme.spacing[3], minWidth: 0 },
  qr: { alignItems: "center", justifyContent: "center", minHeight: 224, maxWidth: "100%" },
}));
