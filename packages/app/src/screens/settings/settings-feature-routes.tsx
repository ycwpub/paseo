import { useMemo, type ComponentType, type ReactNode } from "react";
import {
  BookOpen,
  Blocks,
  Bot,
  Brain,
  Gauge,
  MessageCircle,
  RefreshCw,
  Sparkles,
  Wrench,
} from "lucide-react-native";
import type { SettingsView } from "@/navigation/settings-feature-navigation";
import ProjectSettingsScreen from "@/screens/project-settings-screen";
import ProjectLarkGroupScreen from "@/screens/project-lark-group-screen";
import ProjectLarkGroupsScreen from "@/screens/project-lark-groups-screen";
import { KnowledgeManagementSection } from "@/screens/settings/knowledge/knowledge-management-section";
import { MemoryManagementScreen } from "@/screens/settings/memory/memory-management-screen";
import {
  HostAssistantEditorPage,
  HostAssistantMemoryEditorPage,
  HostInstructionTemplateEditorPage,
  HostInstructionTemplatesPage,
  HostMemorySettingsPage,
  HostMcpEditorPage,
  HostSkillEditorPage,
  HostTeamEditorPage,
} from "@/screens/settings/host-page";
import { HostResourceSyncPage } from "@/screens/settings/shared/host-resource-sync-page";
import { HOST_RESOURCE_SYNC_PAGE_TITLES } from "@/screens/settings/shared/host-resource-sync-model";
import { PluginPage, type PluginPageSubject } from "@/plugins/gallery/plugin-page";
import { ScriptToolSettingsPage } from "@/screens/settings/tools/script-tool-settings-page";
import { CliLoginProfileSettingsPage } from "@/screens/settings/tools/cli-login-profile-settings-page";
import { ProcessEditorScreen } from "@/process-management/process-editor-screen";
import { UsageScreen } from "@/usage/usage-screen";
import { UsageScopeScreen } from "@/usage/usage-scope-screen";
import { ModelScenarioEditor } from "@/model-scenarios/model-scenario-editor";
import { ModelGatewaySettingsPage } from "@/provider-settings/internal/model-gateway-settings-page";
import { ModelAggregatorSettingsPage } from "@/provider-settings/internal/model-aggregator-settings-page";
import { ModelAggregatorTargetPage } from "@/provider-settings/internal/model-aggregator-target-page";
import { ModelApiSettingsPage } from "@/model-api/model-api-settings-page";

export interface SettingsDetailHeader {
  title: string;
  Icon: ComponentType<{ size: number; color: string }>;
  titleAccessory?: ReactNode;
  onBack?: () => void;
}

function InstalledPluginSettingsPage({
  view,
  onBack,
}: {
  view: Extract<SettingsView, { kind: "plugin" }>;
  onBack: () => void;
}) {
  const subject = useMemo<PluginPageSubject>(
    () => ({ kind: "installed", pluginId: view.pluginId, screenId: view.screenId }),
    [view.pluginId, view.screenId],
  );
  return <PluginPage serverId={view.serverId} subject={subject} onBack={onBack} />;
}

// oxlint-disable-next-line complexity -- Nested settings are an exhaustive route switch keyed by view kind.
export function renderNestedSettingsContent(
  view: SettingsView,
  onDone: () => void,
): ReactNode | undefined {
  switch (view.kind) {
    case "model-scenario":
      return (
        <ModelScenarioEditor
          serverId={view.serverId}
          scenarioId={view.scenarioId}
          onDone={onDone}
        />
      );
    case "model-gateway":
      return <ModelGatewaySettingsPage serverId={view.serverId} />;
    case "model-aggregator":
      return <ModelAggregatorSettingsPage serverId={view.serverId} />;
    case "model-aggregator-target":
      return (
        <ModelAggregatorTargetPage
          serverId={view.serverId}
          targetId={view.targetId}
          newSourceType={view.newSourceType}
        />
      );
    case "model-api":
      return <ModelApiSettingsPage serverId={view.serverId} />;
    case "usage-budget":
      return <UsageScreen key={view.serverId} serverId={view.serverId} />;
    case "token-statistics":
      return (
        <UsageScopeScreen
          key={view.serverId}
          serverId={view.serverId}
          initialFilters={view.initialFilters}
          initialScope={view.initialScope}
        />
      );
    case "plugin":
      return <InstalledPluginSettingsPage view={view} onBack={onDone} />;
    case "project":
      return (
        <ProjectSettingsScreen
          serverId={view.serverId}
          projectId={view.projectId}
          onBackToProjects={onDone}
          showBackToProjects={false}
        />
      );
    case "project-lark-groups":
      return <ProjectLarkGroupsScreen serverId={view.serverId} projectId={view.projectId} />;
    case "project-lark-group":
      return (
        <ProjectLarkGroupScreen
          serverId={view.serverId}
          projectId={view.projectId}
          groupId={view.groupId}
          onDone={onDone}
        />
      );
    case "project-knowledge":
      return (
        <KnowledgeManagementSection
          serverId={view.serverId}
          initialScope="project"
          initialProjectId={view.projectId}
        />
      );
    case "memory":
      return (
        <MemoryManagementScreen
          serverId={view.serverId}
          projectId={view.projectId}
          memoryId={view.memoryId}
          embedded
        />
      );
    case "memory-page":
      return <HostMemorySettingsPage serverId={view.serverId} page={view.page} />;
    case "resource-sync":
      return <HostResourceSyncPage serverId={view.serverId} page={view.page} />;
    case "assistant":
      return (
        <HostAssistantEditorPage
          serverId={view.serverId}
          assistantId={view.assistantId}
          onDone={onDone}
        />
      );
    case "assistant-memory":
      return (
        <HostAssistantMemoryEditorPage serverId={view.serverId} assistantId={view.assistantId} />
      );
    case "team":
      return <HostTeamEditorPage serverId={view.serverId} teamId={view.teamId} onDone={onDone} />;
    case "instruction-templates":
      return <HostInstructionTemplatesPage serverId={view.serverId} />;
    case "instruction-template":
      return (
        <HostInstructionTemplateEditorPage
          serverId={view.serverId}
          templateId={view.templateId}
          onDone={onDone}
        />
      );
    case "mcp-server":
      return (
        <HostMcpEditorPage
          serverId={view.serverId}
          mcpServerId={view.mcpServerId}
          onDone={onDone}
        />
      );
    case "skill":
      return (
        <HostSkillEditorPage serverId={view.serverId} skillId={view.skillId} onDone={onDone} />
      );
    case "script-tool":
      return (
        <ScriptToolSettingsPage serverId={view.serverId} toolId={view.toolId} onDone={onDone} />
      );
    case "cli-login-profile":
      return (
        <CliLoginProfileSettingsPage
          serverId={view.serverId}
          profileId={view.profileId}
          onDone={onDone}
        />
      );
    case "process-editor":
      return (
        <ProcessEditorScreen serverId={view.serverId} processId={view.processId} onDone={onDone} />
      );
    default:
      return undefined;
  }
}

export function getResourceDetailHeader(
  view: SettingsView,
  onBack: () => void,
): SettingsDetailHeader | null {
  if (view.kind === "model-scenario")
    return { title: view.scenarioId ? "编辑模型场景" : "新建模型场景", Icon: Sparkles, onBack };
  if (view.kind === "token-statistics") return { title: "Token 统计", Icon: Gauge, onBack };
  return getOtherResourceDetailHeader(view, onBack);
}

function getOtherResourceDetailHeader(
  view: SettingsView,
  onBack: () => void,
): SettingsDetailHeader | null {
  switch (view.kind) {
    case "usage-budget":
      return { title: "预算与高级详情", Icon: Gauge, onBack };
    case "plugin":
      return { title: view.pluginId, Icon: Blocks, onBack };
    case "assistant":
      return { title: view.assistantId ? "编辑助手" : "创建助手", Icon: Bot, onBack };
    case "assistant-memory":
      return { title: "助手记忆", Icon: Brain, onBack };
    case "team":
      return { title: view.teamId ? "编辑团队" : "创建团队", Icon: Bot, onBack };
    case "instruction-templates":
      return { title: "全局指令模板", Icon: Bot, onBack };
    case "instruction-template":
      return {
        title: view.templateId ? "编辑指令模板" : "创建指令模板",
        Icon: Bot,
        onBack,
      };
    case "mcp-server":
      return {
        title: view.mcpServerId ? "编辑 MCP 服务" : "创建 MCP 服务",
        Icon: Wrench,
        onBack,
      };
    case "skill":
      return { title: view.skillId ? "编辑技能" : "创建技能", Icon: Sparkles, onBack };
    case "project-lark-groups":
      return { title: "飞书群上下文", Icon: MessageCircle, onBack };
    case "project-lark-group":
      return {
        title: view.groupId ? "编辑飞书群" : "创建飞书群",
        Icon: MessageCircle,
        onBack,
      };
    case "project-knowledge":
      return { title: "Project 知识", Icon: BookOpen, onBack };
    case "resource-sync":
      return {
        title: HOST_RESOURCE_SYNC_PAGE_TITLES[view.page],
        Icon: RefreshCw,
        onBack,
      };
    default:
      return null;
  }
}
