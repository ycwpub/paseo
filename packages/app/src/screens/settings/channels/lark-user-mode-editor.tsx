/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Form controls and rule/time rows bind their current field or row; memoizing each callback has no memoized consumer. */
import { LarkReplyModeField } from "./lark-reply-mode-field";
import { useMemo, useState } from "react";
import { personalLayout } from "./lark-user-identity-layout";
import { Text, View } from "react-native";
import {
  LarkUserModeInputSchema,
  type LarkUserMode,
  type LarkUserModeInput,
  type LarkUserAccount,
  type LarkUserChat,
} from "@getpaseo/protocol/channel/lark/user-identity";
import type { LarkRuleTree, LarkChannelTarget } from "@getpaseo/protocol/messages";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { HostTextAssistScope } from "@/plugins/text-assist";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { useProjects } from "@/hooks/use-projects";
import { useAssistants } from "@/hooks/use-assistants";
import { useTeams } from "@/hooks/use-teams";
import { settingsStyles } from "@/styles/settings";
import { ModelConfigBox } from "@/model-scenarios/model-config-box";
import type { ModelConfigPatch, ModelConfigValue } from "@/model-scenarios/model-config-value";
import { LarkRuleTreeEditor } from "./lark-rule-tree-editor";
import { WeekdayMultiSelectField } from "./weekday-multi-select-field";

function initial(mode: LarkUserMode | null, accountId: string): LarkUserModeInput {
  if (mode) {
    const { id: _id, revision: _r, createdAt: _c, updatedAt: _u, ...input } = mode;
    return input;
  }
  // The editor permits no account yet; saving validates the selected account.
  return {
    identityType: "user",
    accountId,
    name: "个人替身",
    enabled: false,
    triggerPrefix: "/ai",
    listenScope: "both",
    listenChats: [],
    contextMessages: 10,
    sendMode: "review",
    replyMode: "thread",
    replyInTopic: true,
    replySignature: "AI 替身自动回复，最终结论请以本人确认为准",
    customPrompt: "仅回答工作相关问题；禁止泄露隐私信息；禁止代替用户做承诺。",
    activeTimeRanges: [],
    taskListScope: "processed",
    autoArchiveAgent: false,
    autoDeleteAgent: false,
    target: { kind: "workspace", provider: "claude", cwd: null, workspaceId: null },
  };
}
const choice = <T extends string>(entries: [T, string][]): SelectFieldOption<T>[] =>
  entries.map(([value, label]) => ({ id: value, value, label }));
const selectionDisplay = <T extends string>(options: SelectFieldOption<T>[], value: T | null) => ({
  label: options.find((o) => o.value === value)?.label ?? value ?? "请选择",
});
export function LarkUserModeEditor({
  serverId,
  mode,
  accounts,
  chats,
  onLoadChats,
  onSave,
  onCancel,
  busy,
}: {
  serverId: string;
  mode: LarkUserMode | null;
  accounts: LarkUserAccount[];
  chats: LarkUserChat[];
  busy: boolean;
  onLoadChats: (accountId: string) => void;
  onSave: (input: LarkUserModeInput) => Promise<void>;
  onCancel: () => void;
}) {
  const [form, setForm] = useState(() =>
    initial(mode, accounts.find((a) => a.state !== "disconnected")?.id ?? ""),
  );
  const [chatText, setChatText] = useState(form.listenChats.join(","));
  const [error, setError] = useState<string | null>(null),
    [saving, setSaving] = useState(false);
  const { projects } = useProjects(),
    { assistants } = useAssistants(serverId),
    { teams } = useTeams(serverId);
  const patch = <K extends keyof LarkUserModeInput>(key: K, value: LarkUserModeInput[K]) =>
    setForm((previous) => ({ ...previous, [key]: value }));
  const patchTarget = (value: Partial<LarkChannelTarget>) =>
    setForm((previous) => ({
      ...previous,
      target: { ...previous.target, ...value } as LarkChannelTarget,
    }));
  const changeModelConfig = (next: ModelConfigPatch) => {
    const providerChanged = (next.provider ?? "") !== (form.target.provider ?? "");
    patchTarget({
      provider: next.provider,
      model: next.model,
      modelScenarioId: next.modelScenarioId,
      thinkingOptionId: next.thinkingOptionId,
      speed: next.speed,
      planMode: next.planMode,
      models: next.models,
      ...(providerChanged ? { modeId: null } : {}),
    } as Partial<LarkChannelTarget>);
  };
  const modelConfigValue = useMemo<ModelConfigValue>(
    () => ({
      provider: form.target.provider ?? "",
      model: form.target.model ?? null,
      modelScenarioId: form.target.modelScenarioId ?? null,
      thinkingOptionId: form.target.thinkingOptionId ?? null,
      speed: form.target.speed ?? null,
      planMode: form.target.planMode ?? null,
      models: form.target.models,
    }),
    [
      form.target.provider,
      form.target.model,
      form.target.modelScenarioId,
      form.target.thinkingOptionId,
      form.target.speed,
      form.target.planMode,
      form.target.models,
    ],
  );
  const targetValue =
    form.target.kind === "workspace"
      ? "workspace"
      : `${form.target.kind}:${form.target.kind === "assistant" ? form.target.assistantId : form.target.teamId}`;
  const targets = [
    { id: "workspace", value: "workspace", label: "直接运行 Agent" },
    ...assistants.map((a) => ({
      id: `assistant:${a.id}`,
      value: `assistant:${a.id}`,
      label: `智能体：${a.name}`,
    })),
    ...teams.map((t) => ({ id: `team:${t.id}`, value: `team:${t.id}`, label: `团队：${t.name}` })),
  ];
  const projectOptions = projects.flatMap((p) =>
    p.hosts
      .filter((h) => h.serverId === serverId)
      .map((h) => ({
        id: h.projectId,
        value: h.projectId,
        label: p.projectCustomName || p.projectName,
        description: h.repoRoot,
      })),
  );
  async function save() {
    setError(null);
    setSaving(true);
    try {
      const input = LarkUserModeInputSchema.parse({
        ...form,
        listenChats: chatText.split(/[,，\s]+/u).filter(Boolean),
      });
      if (!input.target.cwd || !input.target.provider)
        throw new Error("请选择 Project 和模型提供方。");
      for (const range of input.activeTimeRanges)
        new Intl.DateTimeFormat("en", { timeZone: range.timezone }).resolvedOptions();
      await onSave(input);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "配置保存失败");
    } finally {
      setSaving(false);
    }
  }
  const select = <T extends string>(
    label: string,
    value: T | null,
    options: SelectFieldOption<T>[],
    onChange: (value: T) => void,
  ) => (
    <SelectField
      label={label}
      value={value}
      selectedDisplay={selectionDisplay(options, value)}
      options={options}
      onChange={onChange}
      placeholder={`选择${label}`}
      emptyText="暂无选项"
    />
  );
  const nameAssist = useMemo<import("@/plugins/text-assist").HostTextAssistOptions>(
    () => ({ mode: "title_generate", label: "名称" }),
    [],
  );
  const promptAssist = useMemo<import("@/plugins/text-assist").HostTextAssistOptions>(
    () => ({
      mode: "prompt_optimize",
      label: "自定义提示词",
      context: { variables: ["message", "context", "lark_invocation_context"] },
    }),
    [],
  );
  const input = (
    label: string,
    value: string,
    change: (v: string) => void,
    hint?: string,
    multiline = false,
  ) => (
    <Field label={label} hint={hint}>
      <FormTextInput
        value={value}
        textAssist={userFieldAssist(label, nameAssist, promptAssist)}
        onChangeText={change}
        multiline={multiline}
        accessibilityLabel={label}
      />
    </Field>
  );
  const retention = form.autoDeleteAgent ? "delete" : "keep";
  const assistScope = useMemo<import("@/plugins/text-assist").HostTextAssistOptions>(
    () => ({
      serverId,
      mode: "prompt_optimize",
      resetKey: mode?.id ?? "new",
      context: () => ({ purpose: "Lark user identity substitute", agentName: form.name }),
    }),
    [serverId, mode, form.name],
  );
  return (
    <HostTextAssistScope {...assistScope} style={personalLayout.editor}>
      <Text style={settingsStyles.rowTitle}>{mode ? "编辑用户身份替身" : "创建用户身份替身"}</Text>
      <Text style={settingsStyles.rowHint}>默认停用；保存后手动启用。</Text>
      <Switch
        value={form.enabled}
        onValueChange={(v) => patch("enabled", v)}
        accessibilityLabel="启用用户身份替身"
      />
      {input("名称", form.name, (v) => patch("name", v))}
      {select(
        "个人账号",
        form.accountId,
        accounts.map((a) => ({ id: a.id, value: a.id, label: `${a.name} · ${a.region}` })),
        (v) => {
          patch("accountId", v);
          patch("listenChats", []);
          setChatText("");
        },
      )}
      {select("Agent", targetValue, targets, (value) => {
        const common = {
          cwd: form.target.cwd,
          workspaceId: form.target.workspaceId,
          projectId: form.target.projectId,
          provider: form.target.provider,
          model: form.target.model,
          modelScenarioId: form.target.modelScenarioId,
          thinkingOptionId: form.target.thinkingOptionId,
          speed: form.target.speed,
          planMode: form.target.planMode,
          models: form.target.models,
          modeId: form.target.modeId,
          review: form.target.review,
        };
        if (value === "workspace") patch("target", { ...common, kind: "workspace" });
        else if (value.startsWith("assistant:"))
          patch("target", { ...common, kind: "assistant", assistantId: value.slice(10) });
        else patch("target", { ...common, kind: "team", teamId: value.slice(5) });
      })}
      {select("Project", form.target.projectId ?? null, projectOptions, (id) => {
        const host = projects
          .flatMap((p) => p.hosts)
          .find((h) => h.serverId === serverId && h.projectId === id);
        if (host) patchTarget({ projectId: id, cwd: host.repoRoot, workspaceId: null });
      })}
      {input(
        "工作目录",
        form.target.cwd ?? "",
        (v) => patchTarget({ cwd: v, projectId: null }),
        "也可填写该主机上的目录；选定 Project 后会话归属该项目。",
      )}
      <ModelConfigBox
        serverId={serverId}
        value={modelConfigValue}
        onChange={changeModelConfig}
        disabled={busy || saving}
        cwd={form.target.cwd}
        allowCustomModel
        review={form.target.review}
        onReviewChange={(review) => patchTarget({ review: review ?? null })}
      />
      {input(
        "触发前缀",
        form.triggerPrefix,
        (v) => patch("triggerPrefix", v),
        "只处理以此前缀开始的文本、富文本和卡片正文。",
      )}
      {select(
        "监听范围",
        form.listenScope,
        choice([
          ["both", "私聊与群聊"],
          ["private", "仅私聊"],
          ["group", "仅群聊"],
        ]),
        (v) => patch("listenScope", v),
      )}
      <Button
        variant="outline"
        disabled={!form.accountId || busy}
        onPress={() => onLoadChats(form.accountId)}
      >
        读取个人会话列表
      </Button>
      {input(
        "监听会话 ID",
        chatText,
        setChatText,
        "多个数字 ID 用逗号分隔，留空表示监听范围内所有会话。",
        true,
      )}
      {input(
        "上下文消息数",
        String(form.contextMessages),
        (v) => patch("contextMessages", Number(v)),
        "0–100，只读取当前会话。",
      )}
      {select(
        "发送方式",
        form.sendMode,
        choice([
          ["review", "先审核后发送"],
          ["auto", "自动发送"],
        ]),
        (v) => patch("sendMode", v),
      )}
      <LarkReplyModeField
        value={form.replyMode}
        onChange={(v) => patch("replyMode", v)}
        disabled={busy}
      />
      {input(
        "回复声明",
        form.replySignature,
        (v) => patch("replySignature", v),
        "附在每条回复末尾。",
        true,
      )}
      {input("自定义提示词", form.customPrompt, (v) => patch("customPrompt", v), undefined, true)}
      <Text style={settingsStyles.rowHint}>
        规则仅使用该个人账号的目录；数字用户 ID 与机器人 open_id
        分开。未配置白名单时由监听范围和触发前缀控制。
      </Text>
      {(
        [
          ["audienceAllowTree", "用户/群白名单", "audience"],
          ["audienceDenyTree", "用户/群黑名单", "audience"],
          ["messageAllowTree", "消息白名单", "message"],
          ["messageDenyTree", "消息黑名单", "message"],
        ] as const
      ).map(([key, label, stage]) => (
        <LarkRuleTreeEditor
          key={key}
          label={label}
          hint={key.includes("Deny") ? "匹配时不处理，黑名单优先。" : "配置后必须匹配此规则树。"}
          tree={form[key] ?? null}
          stage={stage}
          appId={form.accountId}
          inputSupported
          chats={chats.map((c) => ({
            appId: form.accountId,
            groupId: c.id,
            chatId: c.id,
            name: c.name,
            updatedAt: "",
          }))}
          resolveChats={async (_appId, query) =>
            chats
              .filter((c) => c.name.includes(query) || c.id.includes(query))
              .map((c) => ({
                appId: form.accountId,
                groupId: c.id,
                chatId: c.id,
                name: c.name,
                updatedAt: "",
              }))
          }
          onChange={(tree: LarkRuleTree | null) => patch(key, tree)}
        />
      ))}
      <Text style={settingsStyles.rowTitle}>生效时间段（留空表示全天）</Text>
      {form.activeTimeRanges.map((r, index) => {
        const change = (value: Partial<typeof r>) =>
          patch(
            "activeTimeRanges",
            form.activeTimeRanges.map((entry, i) => (i === index ? { ...entry, ...value } : entry)),
          );
        return (
          <View key={r.id} style={personalLayout.fields}>
            <WeekdayMultiSelectField
              value={r.weekdays}
              onChange={(weekdays) => change({ weekdays })}
            />
            {input("开始时间", r.startTime, (startTime) => change({ startTime }))}
            {input("结束时间", r.endTime, (endTime) => change({ endTime }))}
            {input("时区", r.timezone, (timezone) => change({ timezone }))}
            <Button
              variant="outline"
              onPress={() =>
                patch(
                  "activeTimeRanges",
                  form.activeTimeRanges.filter((_, i) => i !== index),
                )
              }
            >
              移除此时间段
            </Button>
          </View>
        );
      })}
      <Button
        variant="outline"
        onPress={() =>
          patch("activeTimeRanges", [
            ...form.activeTimeRanges,
            {
              id: `time-${Date.now()}`,
              weekdays: [1, 2, 3, 4, 5],
              startTime: "09:00",
              endTime: "18:00",
              timezone: "Asia/Shanghai",
            },
          ])
        }
      >
        添加时间段
      </Button>
      {select(
        "完成后的会话",
        form.autoArchiveAgent ? "archive" : retention,
        choice([
          ["keep", "保留并复用"],
          ["archive", "归档会话"],
          ["delete", "删除会话"],
        ]),
        (v) => {
          patch("autoArchiveAgent", v === "archive");
          patch("autoDeleteAgent", v === "delete");
        },
      )}
      {error ? <Text style={settingsStyles.rowError}>{error}</Text> : null}
      <View style={personalLayout.actions}>
        <Button disabled={busy || saving} onPress={() => void save()}>
          保存用户身份替身
        </Button>
        <Button variant="outline" onPress={onCancel}>
          取消编辑
        </Button>
      </View>
    </HostTextAssistScope>
  );
}

function userFieldAssist(
  label: string,
  name: import("@/plugins/text-assist").HostTextAssistOptions,
  prompt: import("@/plugins/text-assist").HostTextAssistOptions,
) {
  if (label === "名称") return name;
  if (label === "自定义提示词") return prompt;
  return undefined;
}
