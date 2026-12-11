import { useCallback, useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import type { WecomManagedBot, WecomAutomationTask } from "@getpaseo/protocol/messages";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { Button } from "@/components/ui/button";
import { settingsStyles } from "@/styles/settings";
import type { LarkChannelDetailNavigation } from "./lark-channel-section";
import type { WecomOnboardingClient } from "./wecom-onboarding-model";
import { WecomOnboardingPage } from "./wecom-onboarding-page";
import { WecomBotEditor } from "./wecom-bot-editor";
import { WecomTaskEditor } from "./wecom-task-editor";
import { useWecomManagement } from "./use-wecom-management";
import {
  WecomBotRow,
  WecomTaskRow,
  WecomTaskLogs,
  wecomListStyles as styles,
} from "./wecom-management-lists";

type Page =
  | { kind: "overview" }
  | { kind: "bot"; bot?: WecomManagedBot }
  | { kind: "apply"; bot?: WecomManagedBot; resumeId?: string }
  | { kind: "task"; taskKind: "proxy" | "group"; task?: WecomAutomationTask }
  | { kind: "logs"; task: WecomAutomationTask };

const emptyBots: WecomManagedBot[] = [];
const emptyTasks: WecomAutomationTask[] = [];
function applicationBotKey(page: Page) {
  return page.kind === "apply" ? page.bot?.botKey : undefined;
}

export function WecomManagementSection({
  serverId,
  onDetailNavigationChange,
}: {
  serverId: string;
  onDetailNavigationChange?: (navigation: LarkChannelDetailNavigation | null) => void;
}) {
  const manager = useWecomManagement(serverId);
  const { perform, client, refresh } = manager;
  const [page, setPage] = useState<Page>({ kind: "overview" });
  const [continuations, setContinuations] = useState<Record<string, string>>({});
  const bots = manager.data?.bots ?? emptyBots;
  const tasks = manager.data?.tasks ?? emptyTasks;
  const busy = manager.busy || !manager.connected;
  const back = useCallback(() => {
    setPage({ kind: "overview" });
    refresh();
  }, [refresh]);
  const apply = useCallback(() => setPage({ kind: "apply" }), []);
  const addBot = useCallback(() => setPage({ kind: "bot" }), []);
  const editBot = useCallback((bot: WecomManagedBot) => setPage({ kind: "bot", bot }), []);
  const pairBot = useCallback((bot: WecomManagedBot) => setPage({ kind: "apply", bot }), []);
  const editTask = useCallback(
    (task: WecomAutomationTask) => setPage({ kind: "task", taskKind: task.kind, task }),
    [],
  );
  const logs = useCallback((task: WecomAutomationTask) => setPage({ kind: "logs", task }), []);
  const addProxy = useCallback(() => setPage({ kind: "task", taskKind: "proxy" }), []);
  const addGroup = useCallback(() => setPage({ kind: "task", taskKind: "group" }), []);
  const resume = useCallback(
    (scope: string) =>
      setPage({
        kind: "apply",
        bot: bots.find((bot) => bot.botKey === scope),
        resumeId: continuations[scope],
      }),
    [bots, continuations],
  );
  const botKey = applicationBotKey(page);
  const continueLater = useCallback(
    (id: string) => {
      setContinuations((current) => ({ ...current, [botKey ?? "new"]: id }));
      back();
    },
    [back, botKey],
  );
  const applicationClient = useMemo<WecomOnboardingClient>(
    () => ({
      applyWecomBot: (options = {}, onLateApplication) => {
        if (!client) return Promise.reject(new Error("主机已断开连接"));
        return client.manageWecomChannel({ action: "apply", botKey, options }, onLateApplication);
      },
      getWecomBotApplication: ({ applicationId }) =>
        client!.manageWecomChannel({ action: "application", applicationId, command: "get" }),
      retryWecomBotApplication: ({ applicationId }) =>
        client!.manageWecomChannel({ action: "application", applicationId, command: "retry" }),
      cancelWecomBotApplication: ({ applicationId }) =>
        client!.manageWecomChannel({ action: "application", applicationId, command: "cancel" }),
    }),
    [botKey, client],
  );
  useEffect(() => {
    if (page.kind === "apply") return;
    const title = pageTitle(page);
    onDetailNavigationChange?.(title ? { title, onBack: back } : null);
    return () => onDetailNavigationChange?.(null);
  }, [back, onDetailNavigationChange, page]);
  if (page.kind === "apply" && client)
    return (
      <WecomOnboardingPage
        serverId={serverId}
        client={client}
        applicationClient={applicationClient}
        managed
        config={page.bot?.config ?? null}
        initialApplicationId={page.resumeId}
        onBack={back}
        onContinue={continueLater}
        onDetailNavigationChange={onDetailNavigationChange}
      />
    );
  if (page.kind === "bot")
    return (
      <WecomBotEditor
        key={page.bot?.botKey ?? "new"}
        serverId={serverId}
        bot={page.bot}
        busy={busy}
        onSave={perform}
        onBack={back}
      />
    );
  if (page.kind === "task")
    return (
      <WecomTaskEditor
        key={page.task?.id ?? page.taskKind}
        serverId={serverId}
        bots={bots}
        task={page.task}
        kind={page.taskKind}
        busy={busy}
        onSave={perform}
        onBack={back}
      />
    );
  if (page.kind === "logs")
    return <WecomTaskLogs serverId={serverId} task={page.task} logs={manager.data?.logs ?? []} />;
  return (
    <WecomManagementOverview
      manager={manager}
      bots={bots}
      tasks={tasks}
      busy={busy}
      continuations={continuations}
      resume={resume}
      apply={apply}
      addBot={addBot}
      editBot={editBot}
      pairBot={pairBot}
      addProxy={addProxy}
      addGroup={addGroup}
      editTask={editTask}
      logs={logs}
    />
  );
}

function pageTitle(page: Page): string | null {
  if (page.kind === "bot") return page.bot ? "编辑企业微信机器人" : "添加企业微信机器人";
  if (page.kind === "task")
    return `${page.task ? "编辑" : "新增"}${page.taskKind === "proxy" ? "替身" : "群消息处理"}`;
  if (page.kind === "logs") return `${page.task.name} · 任务记录`;
  return null;
}

function WecomManagementOverview({
  manager,
  bots,
  tasks,
  busy,
  continuations,
  resume,
  apply,
  addBot,
  editBot,
  pairBot,
  addProxy,
  addGroup,
  editTask,
  logs,
}: {
  manager: ReturnType<typeof useWecomManagement>;
  bots: WecomManagedBot[];
  tasks: WecomAutomationTask[];
  busy: boolean;
  continuations: Record<string, string>;
  resume: (scope: string) => void;
  apply: () => void;
  addBot: () => void;
  editBot: (bot: WecomManagedBot) => void;
  pairBot: (bot: WecomManagedBot) => void;
  addProxy: () => void;
  addGroup: () => void;
  editTask: (task: WecomAutomationTask) => void;
  logs: (task: WecomAutomationTask) => void;
}) {
  const { perform, refresh } = manager;
  const botActions = useMemo(
    () => (
      <View style={styles.actions}>
        <Button size="sm" variant="secondary" onPress={apply} disabled={busy || manager.loading}>
          一键申请机器人
        </Button>
        <Button size="sm" variant="outline" onPress={addBot} disabled={busy || manager.loading}>
          手动添加
        </Button>
      </View>
    ),
    [addBot, apply, busy, manager.loading],
  );
  const proxyAction = useMemo(
    () => (
      <Button size="sm" variant="outline" onPress={addProxy} disabled={busy || !bots.length}>
        新增替身
      </Button>
    ),
    [addProxy, bots.length, busy],
  );
  const groupAction = useMemo(
    () => (
      <Button size="sm" variant="outline" onPress={addGroup} disabled={busy || !bots.length}>
        新增群消息处理
      </Button>
    ),
    [addGroup, bots.length, busy],
  );
  return (
    <View style={styles.content} testID="wecom-management">
      <SettingsSection title="企业微信机器人" trailing={botActions}>
        <View style={styles.content}>
          <Text style={settingsStyles.rowHint}>机器人各自管理连接、本人身份和审批账号。</Text>
          {Object.keys(continuations).map((scope) => (
            <WecomResumeButton
              key={scope}
              scope={scope}
              name={bots.find((bot) => bot.botKey === scope)?.config.name}
              onResume={resume}
              busy={busy}
            />
          ))}
          {manager.loading ? <Text style={settingsStyles.rowHint}>正在加载机器人…</Text> : null}
          {!manager.loading && !bots.length && !manager.error ? (
            <Text style={settingsStyles.rowHint}>暂无机器人，点击一键申请开始。</Text>
          ) : null}
          {bots.map((bot) => (
            <WecomBotRow
              key={bot.botKey}
              bot={bot}
              busy={busy}
              perform={perform}
              onEdit={editBot}
              onPair={pairBot}
            />
          ))}
        </View>
      </SettingsSection>
      <SettingsSection title="替身" trailing={proxyAction}>
        <View style={styles.content}>
          <Text style={settingsStyles.rowHint}>处理发给机器人的私聊消息。</Text>
          {tasks
            .filter((task) => task.kind === "proxy")
            .map((task) => (
              <WecomTaskRow
                key={task.id}
                task={task}
                busy={busy}
                perform={perform}
                onEdit={editTask}
                onLogs={logs}
              />
            ))}
        </View>
      </SettingsSection>
      <SettingsSection title="群消息处理" trailing={groupAction}>
        <View style={styles.content}>
          <Text style={settingsStyles.rowHint}>处理平台实际推送给机器人的群消息。</Text>
          {tasks
            .filter((task) => task.kind === "group")
            .map((task) => (
              <WecomTaskRow
                key={task.id}
                task={task}
                busy={busy}
                perform={perform}
                onEdit={editTask}
                onLogs={logs}
              />
            ))}
        </View>
      </SettingsSection>
      {!manager.connected ? <Text style={settingsStyles.rowError}>主机已断开连接</Text> : null}
      {manager.error ? (
        <View style={styles.content}>
          <Text style={settingsStyles.rowError}>{manager.error}</Text>
          <Button variant="outline" onPress={refresh}>
            重试
          </Button>
        </View>
      ) : null}
    </View>
  );
}

function WecomResumeButton({
  scope,
  name,
  onResume,
  busy,
}: {
  scope: string;
  name?: string;
  onResume: (scope: string) => void;
  busy: boolean;
}) {
  const resume = useCallback(() => onResume(scope), [onResume, scope]);
  return (
    <Button variant="outline" onPress={resume} disabled={busy}>
      续办申请{name ? ` · ${name}` : ""}
    </Button>
  );
}
