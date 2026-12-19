/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-new-object-as-prop -- Host and account controls bind current selections. */
import { useEffect, useState, type ReactNode } from "react";
import { ScrollView, Text, View } from "react-native";
import { PanelLeftOpen } from "lucide-react-native";
import type {
  LarkWorkbenchConfig,
  LarkWorkbenchConversation,
} from "@getpaseo/protocol/channel/lark/workbench-types";
import { MenuHeader } from "@/components/headers/menu-header";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useHostFeature } from "@/runtime/host-features";
import { useHosts } from "@/runtime/host-runtime";
import { useLarkUserIdentity } from "@/screens/settings/channels/use-lark-user-identity";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { usePanelStore } from "@/stores/panel-store";
import { useWorkbench } from "./use-workbench";
import { WorkbenchInbox } from "./inbox";
import { ConversationEditor, WorkbenchSettings } from "./settings";
import { useWorkbenchStyles } from "./styles";
import { useWorkbenchLocalState } from "./local-state";
import { WorkbenchAgentOutput } from "./agent-output";
import type { WorkbenchMessageQuery } from "./model";

function workbenchErrorText(error: unknown): string {
  if (error instanceof Error)
    return error.message.replace(/^Error:\s*/u, "") || "飞书工作台操作失败，请重试。";
  return String(error).replace(/^Error:\s*/u, "");
}

export function WorkbenchScreen() {
  const styles = useWorkbenchStyles();
  const hosts = useHosts();
  const isCompact = useIsCompactFormFactor();
  const sidebarOpen = usePanelStore((state) => state.desktop.agentListOpen);
  const openSidebar = usePanelStore((state) => state.openDesktopAgentList);
  const [selectedHost, setSelectedHost] = useState<string | null>(null);
  const serverId =
    hosts.find((host) => host.serverId === selectedHost)?.serverId ?? hosts[0]?.serverId;
  return (
    <View style={styles.root}>
      <MenuHeader title="飞书工作台" />
      <View style={styles.toolbar}>
        <View style={styles.row}>
          {!isCompact && !sidebarOpen ? (
            <Button
              size="sm"
              variant="outline"
              leftIcon={PanelLeftOpen}
              accessibilityLabel="展开工作区导航"
              testID="workbench-expand-sidebar"
              onPress={() => openSidebar?.()}
            >
              展开导航
            </Button>
          ) : null}
          <SelectField
            field={false}
            label="主机"
            value={serverId ?? null}
            selectedDisplay={
              hosts.find((host) => host.serverId === serverId)
                ? { label: hosts.find((host) => host.serverId === serverId)!.label }
                : null
            }
            placeholder="选择主机"
            options={hosts.map((host) => ({
              id: host.serverId,
              value: host.serverId,
              label: host.label,
            }))}
            onChange={setSelectedHost}
            emptyText="请先连接主机"
          />
        </View>
      </View>
      {serverId ? (
        <HostWorkbench key={serverId} serverId={serverId} />
      ) : (
        <Text style={styles.muted}>请先连接主机，再配置飞书个人账号。</Text>
      )}
    </View>
  );
}
function HostWorkbench({ serverId }: { serverId: string }) {
  const styles = useWorkbenchStyles();
  const workbench = useWorkbench(serverId);
  const identity = useLarkUserIdentity(serverId, useHostFeature(serverId, "larkUserIdentity"));
  const selected = useWorkbenchLocalState((state) => state.accounts[serverId]);
  const setAccount = useWorkbenchLocalState((state) => state.setAccount);
  const [settings, setSettings] = useState(false);
  const enabled = workbench.configs.filter((config) => config.enabled);
  const account = enabled.find((config) => config.accountId === selected) ?? enabled[0];
  let content: ReactNode = (
    <View style={styles.content}>
      <Text style={styles.title}>开启你的飞书工作台</Text>
      <Text style={styles.muted}>在工作台设置中选择个人身份并开启，即可整理消息和人工事项。</Text>
    </View>
  );
  if (!workbench.supported)
    content = <Text style={styles.muted}>当前主机不支持飞书工作台，请升级主机。</Text>;
  else if (settings)
    content = (
      <ScrollView>
        <WorkbenchSettings serverId={serverId} />
      </ScrollView>
    );
  else if (account)
    content = <AccountWorkbench key={account.accountId} serverId={serverId} config={account} />;
  return (
    <View style={styles.root}>
      <View style={styles.toolbar}>
        <View style={styles.row}>
          <SelectField
            field={false}
            label="当前用户身份"
            value={account?.accountId ?? null}
            selectedDisplay={
              account
                ? {
                    label:
                      identity.accounts.find((entry) => entry.id === account.accountId)?.name ??
                      account.accountId,
                  }
                : null
            }
            placeholder="选择当前用户身份"
            options={enabled.map((config) => ({
              id: config.accountId,
              value: config.accountId,
              label:
                identity.accounts.find((entry) => entry.id === config.accountId)?.name ??
                config.accountId,
            }))}
            onChange={(id) => setAccount(serverId, id)}
            emptyText="尚未开启任何用户工作台"
          />
          <Button variant="outline" onPress={() => setSettings((value) => !value)}>
            {settings ? "返回工作台" : "工作台设置"}
          </Button>
        </View>
        <Text style={styles.muted}>
          {workbench.connected ? "主机已连接" : "主机未连接"} ·{" "}
          {identity.accounts.find((entry) => entry.id === account?.accountId)?.state ??
            "等待个人身份"}
          {account
            ? ` · 其他 AI Project：${account.defaultProjectId ?? "未设置"} · 总结 Project：${account.summaryProjectId ?? account.defaultProjectId ?? "未设置"}`
            : ""}
        </Text>
        {workbench.error ? (
          <Text accessibilityRole="alert" style={styles.error}>
            {workbenchErrorText(workbench.error)}
          </Text>
        ) : null}
      </View>
      {content}
    </View>
  );
}
function AccountWorkbench({ serverId, config }: { serverId: string; config: LarkWorkbenchConfig }) {
  const [query, setQuery] = useState<WorkbenchMessageQuery>({ filter: "all", completed: false });
  const workbench = useWorkbench(serverId, config.accountId, query);
  const identity = useLarkUserIdentity(serverId, useHostFeature(serverId, "larkUserIdentity"));
  const [conversation, setConversation] = useState<LarkWorkbenchConversation | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const styles = useWorkbenchStyles();
  const { supported, connected, request } = workbench;
  useEffect(() => {
    if (!supported || !connected) return;
    let active = true;
    void request({ op: "sync", accountId: config.accountId })
      .then(() => {
        if (active) setSyncError(null);
        return null;
      })
      .catch((reason) => {
        if (active) setSyncError(workbenchErrorText(reason));
        return null;
      });
    return () => {
      active = false;
    };
  }, [config.accountId, connected, supported, request]);
  if (conversation)
    return (
      <ConversationEditor
        serverId={serverId}
        conversation={conversation}
        modes={identity.modes}
        request={workbench.request}
        onClose={() => setConversation(null)}
      />
    );
  return (
    <View style={styles.root}>
      {syncError || workbench.error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {syncError ?? workbenchErrorText(workbench.error)}
        </Text>
      ) : null}
      <WorkbenchInbox
        serverId={serverId}
        accountId={config.accountId}
        config={workbench.configs.find((entry) => entry.accountId === config.accountId) ?? config}
        modes={identity.modes}
        messages={workbench.messages}
        followedMessages={workbench.followedMessages}
        matters={workbench.matters}
        meetings={workbench.meetings}
        followedMatters={workbench.followedMatters}
        contacts={workbench.contacts}
        conversations={workbench.conversations}
        profiles={workbench.profiles}
        counts={workbench.counts}
        sync={workbench.sync}
        tasks={workbench.tasks}
        assistantStatus={workbench.assistantStatus}
        assistantDigest={workbench.assistantDigest}
        request={workbench.request}
        onRefresh={workbench.refresh}
        onConfigureConversation={setConversation}
        renderAgentOutput={(agentId) => (
          <WorkbenchAgentOutput key={agentId} serverId={serverId} agentId={agentId} />
        )}
        onOpenAgent={(agentId) => navigateToAgent({ serverId, agentId, pin: true })}
        onLoadMore={workbench.loadMore}
        hasMore={workbench.hasMore}
        busy={workbench.fetching}
        onQueryChange={setQuery}
      />
    </View>
  );
}
