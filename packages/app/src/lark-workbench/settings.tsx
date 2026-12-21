/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-new-object-as-prop -- Editors bind scoped configuration fields. */
import { useState } from "react";
import { ScrollView, Text, View } from "react-native";
import type {
  LarkWorkbenchConfig,
  LarkWorkbenchConversation,
  LarkWorkbenchConversationSettings,
  LarkWorkbenchMatter,
  LarkWorkbenchMatterSettings,
} from "@getpaseo/protocol/channel/lark/workbench-types";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SelectField } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { useProjects } from "@/hooks/use-projects";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { OptionalModelScenarioField } from "@/model-scenarios/model-scenario-field";
import { LarkUserModelField } from "@/screens/settings/channels/lark-user-model-field";
import { buildProviderOptions } from "@/screens/settings/channels/lark-agent-options";
import { useLarkUserIdentity } from "@/screens/settings/channels/use-lark-user-identity";
import { useHostFeature } from "@/runtime/host-features";
import { useWorkbench } from "./use-workbench";
import type { WorkbenchRequest } from "./inbox";
import { useWorkbenchStyles } from "./styles";

export function WorkbenchSettings({ serverId }: { serverId: string }) {
  const styles = useWorkbenchStyles();
  const identity = useLarkUserIdentity(serverId, useHostFeature(serverId, "larkUserIdentity"));
  const [selected, setSelected] = useState<string | null>(null);
  const accountId = selected ?? identity.accounts[0]?.id;
  const workbench = useWorkbench(serverId, accountId);
  const config = workbench.configs.find((entry) => entry.accountId === accountId);
  return (
    <View style={styles.form} testID="lark-workbench-settings">
      <Text style={styles.title}>飞书工作台</Text>
      <Text style={styles.muted}>按个人身份启用工作台，设置默认 Project、模型与关注规则。</Text>
      <SelectField
        label="用户身份"
        value={accountId ?? null}
        selectedDisplay={
          identity.accounts.find((account) => account.id === accountId)
            ? { label: identity.accounts.find((account) => account.id === accountId)!.name }
            : null
        }
        options={identity.accounts.map((account) => ({
          id: account.id,
          value: account.id,
          label: account.name,
          description: `${account.region} · ${account.state}`,
        }))}
        onChange={setSelected}
        placeholder="选择个人账号"
        emptyText="请先在飞书渠道添加个人账号"
      />
      {!workbench.supported ? (
        <Text style={styles.muted}>当前主机不支持飞书工作台，请升级主机。</Text>
      ) : null}
      {identity.error || workbench.error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {(identity.error ?? workbench.error) instanceof Error
            ? (identity.error ?? workbench.error)!.message
            : String(identity.error ?? workbench.error)}
        </Text>
      ) : null}
      {accountId && workbench.supported && !workbench.loading ? (
        <ConfigEditor
          key={accountId}
          serverId={serverId}
          config={config ?? { accountId, enabled: false }}
          request={workbench.request}
        />
      ) : null}
    </View>
  );
}

function ids(value: string) {
  return [
    ...new Set(
      value
        .split(/[\s,，;；]+/u)
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  ];
}
function threshold(value: string) {
  if (!value.trim()) return null;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1)
    throw new Error("人数阈值必须是正整数，留空表示不使用人数条件");
  return number;
}
// oxlint-disable-next-line complexity -- Account defaults, rules and two routing sets share one persisted form.
export function ConfigEditor({
  serverId,
  config,
  request,
}: {
  serverId: string;
  config: LarkWorkbenchConfig;
  request: WorkbenchRequest;
}) {
  const styles = useWorkbenchStyles();
  const [draft, setDraft] = useState(config);
  const [groupUsers, setGroupUsers] = useState((config.watchedGroupRule?.userIds ?? []).join(", "));
  const [groupMax, setGroupMax] = useState(String(config.watchedGroupRule?.maxMemberCount ?? ""));
  const [senders, setSenders] = useState((config.mentionAllRule?.senderIds ?? []).join(", "));
  const [mentionMax, setMentionMax] = useState(String(config.mentionAllRule?.maxMemberCount ?? ""));
  const [users, setUsers] = useState((config.watchedUserIds ?? []).join(", "));
  const [chats, setChats] = useState((config.watchedChatIds ?? []).join(", "));
  const [ignoredChats, setIgnoredChats] = useState((config.ignoredChatIds ?? []).join(", "));
  const [ignoredBots, setIgnoredBots] = useState((config.ignoredBotIds ?? []).join(", "));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  async function save() {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const allUsers = [...ids(users), ...ids(groupUsers), ...ids(senders)];
      if (allUsers.some((id) => !/^\d+$/u.test(id)))
        throw new Error("请使用当前个人身份目录中的数字用户 ID");
      const watchedChatIds = ids(chats);
      const result = await request({
        op: "configure",
        accountId: config.accountId,
        config: {
          ...draft,
          watchedUserIds: ids(users),
          watchedChatIds,
          excludedWatchedChatIds: (draft.excludedWatchedChatIds ?? []).filter(
            (id) => !watchedChatIds.includes(id),
          ),
          ignoredChatIds: ids(ignoredChats),
          ignoredBotIds: ids(ignoredBots),
          watchedGroupRule: { userIds: ids(groupUsers), maxMemberCount: threshold(groupMax) },
          mentionAllRule: { senderIds: ids(senders), maxMemberCount: threshold(mentionMax) },
        },
      });
      if (result.error) throw new Error(result.error);
      setSaved(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <View style={styles.content}>
      <Field label="开启飞书工作台">
        <Switch
          value={draft.enabled}
          onValueChange={(enabled) => setDraft((value) => ({ ...value, enabled }))}
        />
      </Field>
      <Field
        label="无事项会议自动完成"
        hint="会议总结成功后没有任何事项时自动标记为已完成；关闭时显示“无事项”，需要手动完成。"
      >
        <Switch
          value={draft.autoCompleteEmptyMeetings === true}
          onValueChange={(autoCompleteEmptyMeetings) =>
            setDraft((value) => ({ ...value, autoCompleteEmptyMeetings }))
          }
        />
      </Field>
      <Text style={styles.title}>整理为事项（自动总结）</Text>
      <Text style={styles.muted}>未配置时沿用下方其他 AI 任务的默认 Project 和模型。</Text>
      <RoutingFields
        serverId={serverId}
        projectId={draft.summaryProjectId ?? null}
        provider={draft.summaryProvider ?? null}
        model={draft.summaryModel ?? null}
        scenarioId={draft.summaryModelScenarioId ?? null}
        inheritLabel="继承其他 AI 任务默认"
        onChange={(value) =>
          setDraft((current) => ({
            ...current,
            summaryProjectId: value.projectId,
            summaryProvider: value.provider,
            summaryModel: value.model,
            summaryModelScenarioId: value.modelScenarioId,
          }))
        }
      />
      <Field
        label="事项整理作为后台任务"
        hint="开启后在后台运行，不在默认任务列表中展示；关闭后作为前台任务运行。修改后后续事项总结会使用新的运行方式。"
      >
        <Switch
          value={draft.matterSummaryBackground !== false}
          onValueChange={(matterSummaryBackground) =>
            setDraft((current) => ({ ...current, matterSummaryBackground }))
          }
          accessibilityLabel="事项整理作为后台任务"
          testID="lark-workbench-matter-summary-background-switch"
        />
      </Field>
      <Text style={styles.title}>其他 AI 任务（AI 对话 / 指派 AI 处理）</Text>
      <RoutingFields
        serverId={serverId}
        projectId={draft.defaultProjectId ?? null}
        provider={draft.defaultProvider ?? null}
        model={draft.defaultModel ?? null}
        scenarioId={draft.defaultModelScenarioId ?? null}
        onChange={(value) =>
          setDraft((current) => ({
            ...current,
            defaultProjectId: value.projectId,
            defaultProvider: value.provider,
            defaultModel: value.model,
            defaultModelScenarioId: value.modelScenarioId,
          }))
        }
      />
      <Field
        label="关注用户"
        hint="个人目录中的数字用户 ID，多个用逗号分隔。也可在消息详情中直接关注。"
      >
        <FormTextInput accessibilityLabel="关注用户 ID" value={users} onChangeText={setUsers} />
      </Field>
      <Field label="关注群聊" hint="当前个人身份可访问的群聊 ID，多个用逗号分隔。">
        <FormTextInput accessibilityLabel="关注群聊 ID" value={chats} onChangeText={setChats} />
      </Field>
      <Field
        label="不关注的群聊"
        hint="不关注群聊的群聊 ID，多个用逗号分隔。这些群的消息不会落本地缓存，也不会送给 AI 总结为事项。"
      >
        <FormTextInput
          accessibilityLabel="不关注的群聊 ID"
          value={ignoredChats}
          onChangeText={setIgnoredChats}
        />
      </Field>
      <Field
        label="忽略的机器人"
        hint="忽略机器人的数字用户 ID，多个用逗号分隔。这些机器人发送的消息会自动过滤，不落本地缓存，也不参与 AI 事项总结。"
      >
        <FormTextInput
          accessibilityLabel="忽略的机器人 ID"
          value={ignoredBots}
          onChangeText={setIgnoredBots}
        />
      </Field>
      <Text style={styles.title}>群成员关注规则</Text>
      <Text style={styles.muted}>
        群聊包含任一指定用户，且真实群成员人数小于阈值，两项同时成立才关注。
      </Text>
      <Field label="任一指定用户">
        <FormTextInput
          accessibilityLabel="群规则用户 ID"
          value={groupUsers}
          onChangeText={setGroupUsers}
        />
      </Field>
      <Field label="群成员人数小于">
        <FormTextInput
          accessibilityLabel="关注群聊人数阈值"
          keyboardType="number-pad"
          value={groupMax}
          onChangeText={setGroupMax}
        />
      </Field>
      <Text style={styles.title}>@全体归类规则</Text>
      <Text style={styles.muted}>
        仅对真正 @全体的群消息：指定用户发送，或者群成员人数小于阈值，满足任一项即可进入
        @群聊事项。人数未知时不会命中人数条件。
      </Text>
      <Field label="指定发送者">
        <FormTextInput
          accessibilityLabel="@全体发送者 ID"
          value={senders}
          onChangeText={setSenders}
        />
      </Field>
      <Field label="或者群成员人数小于">
        <FormTextInput
          accessibilityLabel="@全体人数阈值"
          keyboardType="number-pad"
          value={mentionMax}
          onChangeText={setMentionMax}
        />
      </Field>
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
      {saved ? <Text style={styles.muted}>设置已保存</Text> : null}
      <Button disabled={busy} onPress={() => void save()}>
        保存工作台设置
      </Button>
    </View>
  );
}

interface RoutingValue {
  projectId: string | null;
  provider: string | null;
  model: string | null;
  modelScenarioId: string | null;
}
function RoutingFields({
  serverId,
  projectId,
  provider,
  model,
  scenarioId,
  inheritLabel = "继承默认",
  onChange,
}: {
  serverId: string;
  projectId: string | null;
  provider: string | null;
  model: string | null;
  scenarioId: string | null;
  inheritLabel?: string;
  onChange: (value: RoutingValue) => void;
}) {
  const { projects } = useProjects();
  const snapshot = useProvidersSnapshot(serverId);
  const projectOptions = projects.flatMap((project) =>
    project.hosts
      .filter((host) => host.serverId === serverId)
      .map((host) => ({
        id: host.projectId,
        value: host.projectId,
        label: project.projectCustomName ?? project.projectName,
      })),
  );
  const current = { projectId, provider, model, modelScenarioId: scenarioId };
  const change = (patch: Partial<RoutingValue>) => onChange({ ...current, ...patch });
  return (
    <>
      <SelectField
        label="Project"
        value={projectId ?? ""}
        options={[
          { id: "inherit", value: "", label: `${inheritLabel} / 暂不配置` },
          ...projectOptions,
        ]}
        placeholder="选择 Project"
        emptyText="当前主机暂无可用 Project"
        selectedDisplay={
          projectOptions.find((entry) => entry.value === projectId) ?? {
            label: projectId ?? `${inheritLabel} / 暂不配置`,
          }
        }
        searchable
        onChange={(value) => change({ projectId: value || null })}
      />
      <OptionalModelScenarioField
        serverId={serverId}
        value={scenarioId}
        onChange={(value) => change({ modelScenarioId: value, provider: null, model: null })}
      />
      {!scenarioId ? (
        <>
          <SelectField
            label="模型提供方"
            value={provider ?? ""}
            selectedDisplay={{
              label:
                snapshot.entries?.find((entry) => entry.provider === provider)?.label ??
                provider ??
                inheritLabel,
            }}
            placeholder="选择模型提供方"
            emptyText="暂无可用模型提供方"
            options={[
              { id: "inherit", value: "", label: inheritLabel },
              ...buildProviderOptions(snapshot.entries ?? []),
            ]}
            onChange={(value) => change({ provider: value || null, model: null })}
          />
          <LarkUserModelField
            models={snapshot.entries?.find((entry) => entry.provider === provider)?.models ?? []}
            model={model}
            loading={snapshot.isLoading}
            onChange={(value) => change({ model: value })}
          />
        </>
      ) : null}
    </>
  );
}

export function ConversationEditor({
  serverId,
  conversation,
  modes,
  request,
  onClose,
}: {
  serverId: string;
  conversation: LarkWorkbenchConversation;
  modes: { id: string; name: string }[];
  request: WorkbenchRequest;
  onClose: () => void;
}) {
  const styles = useWorkbenchStyles();
  const [draft, setDraft] = useState<LarkWorkbenchConversationSettings>(
    conversation.settings ?? {},
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    setError(null);
    try {
      const result = await request({
        op: "conversation",
        accountId: conversation.accountId,
        chatId: conversation.chatId,
        settings: draft,
      });
      if (result.error) throw new Error(result.error);
      onClose();
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <ScrollView>
      <View style={styles.form}>
        <Text style={styles.title}>{conversation.name} · 会话设置</Text>
        <Text style={styles.muted}>
          事项专属设置优先于会话设置，会话设置优先于账号默认；留空恢复继承。
        </Text>
        <Text style={styles.title}>事项总结</Text>
        <RoutingFields
          serverId={serverId}
          projectId={draft.summaryProjectId ?? null}
          provider={draft.summaryProvider ?? null}
          model={draft.summaryModel ?? null}
          scenarioId={draft.summaryModelScenarioId ?? null}
          inheritLabel="继承账号总结默认"
          onChange={(value) =>
            setDraft((current) => ({
              ...current,
              summaryProjectId: value.projectId,
              summaryProvider: value.provider,
              summaryModel: value.model,
              summaryModelScenarioId: value.modelScenarioId,
            }))
          }
        />
        <Text style={styles.title}>其他 AI 任务</Text>
        <RoutingFields
          serverId={serverId}
          projectId={draft.projectId ?? null}
          provider={draft.provider ?? null}
          model={draft.model ?? null}
          scenarioId={draft.modelScenarioId ?? null}
          inheritLabel="继承账号默认"
          onChange={(value) =>
            setDraft((current) => ({
              ...current,
              projectId: value.projectId,
              provider: value.provider,
              model: value.model,
              modelScenarioId: value.modelScenarioId,
            }))
          }
        />
        <SelectField
          label="替身模式"
          value={draft.substituteModeId ?? ""}
          options={[
            { id: "none", value: "", label: "关闭替身" },
            ...modes.map((mode) => ({ id: mode.id, value: mode.id, label: mode.name })),
          ]}
          selectedDisplay={{
            label: modes.find((mode) => mode.id === draft.substituteModeId)?.name ?? "关闭替身",
          }}
          placeholder="选择替身模式"
          emptyText="尚未配置替身模式"
          onChange={(value) =>
            setDraft((current) => ({
              ...current,
              substituteModeId: value || null,
              substitute: { ...current.substitute, enabled: !!value },
            }))
          }
        />
        <Text style={styles.muted}>
          保存模式后创建会话替身配置；私聊和
          @本人群消息触发。关注规则只收集事项。多个任务竞争同一话题，由先取得共享锁的任务处理。
        </Text>
        <SelectField
          label="发送方式"
          value={draft.substitute?.sendMode ?? "review"}
          options={[
            { id: "review", value: "review", label: "审核后发送" },
            { id: "auto", value: "auto", label: "自动发送" },
          ]}
          selectedDisplay={{
            label: draft.substitute?.sendMode === "auto" ? "自动发送" : "审核后发送",
          }}
          placeholder="选择发送方式"
          emptyText="暂无发送方式"
          onChange={(value) =>
            setDraft((current) => ({
              ...current,
              substitute: {
                ...current.substitute,
                enabled: !!current.substituteModeId,
                sendMode: value as "auto" | "review",
              },
            }))
          }
        />
        {error ? (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        ) : null}
        <View style={styles.row}>
          <Button disabled={busy} onPress={() => void save()}>
            保存会话设置
          </Button>
          <Button variant="ghost" onPress={onClose}>
            返回工作台
          </Button>
        </View>
      </View>
    </ScrollView>
  );
}

export function MatterRoutingEditor({
  serverId,
  matter,
  request,
  onClose,
  onSaved,
}: {
  serverId: string;
  matter: LarkWorkbenchMatter;
  request: WorkbenchRequest;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const styles = useWorkbenchStyles();
  const [draft, setDraft] = useState<LarkWorkbenchMatterSettings>(matter.settings ?? {});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    setError(null);
    try {
      const result = await request({
        op: "matter_settings",
        accountId: matter.accountId,
        matterId: matter.id,
        settings: draft,
      });
      if (result.error) throw new Error(result.error);
      onSaved?.();
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <View style={styles.card} testID="workbench-matter-settings">
      <Text style={styles.title}>事项设置</Text>
      <Text style={styles.muted}>事项专属设置优先于会话和账号默认；留空恢复继承。</Text>
      <Text style={styles.title}>事项总结</Text>
      <RoutingFields
        serverId={serverId}
        projectId={draft.summaryProjectId ?? null}
        provider={draft.summaryProvider ?? null}
        model={draft.summaryModel ?? null}
        scenarioId={draft.summaryModelScenarioId ?? null}
        inheritLabel="继承会话 / 账号默认"
        onChange={(value) =>
          setDraft((current) => ({
            ...current,
            summaryProjectId: value.projectId,
            summaryProvider: value.provider,
            summaryModel: value.model,
            summaryModelScenarioId: value.modelScenarioId,
          }))
        }
      />
      <Text style={styles.title}>其他 AI 任务</Text>
      <RoutingFields
        serverId={serverId}
        projectId={draft.projectId ?? null}
        provider={draft.provider ?? null}
        model={draft.model ?? null}
        scenarioId={draft.modelScenarioId ?? null}
        inheritLabel="继承会话 / 账号默认"
        onChange={(value) =>
          setDraft((current) => ({
            ...current,
            projectId: value.projectId,
            provider: value.provider,
            model: value.model,
            modelScenarioId: value.modelScenarioId,
          }))
        }
      />
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
      <View style={styles.row}>
        <Button disabled={busy} onPress={() => void save()}>
          保存事项设置
        </Button>
        <Button variant="ghost" onPress={onClose}>
          取消
        </Button>
      </View>
    </View>
  );
}
