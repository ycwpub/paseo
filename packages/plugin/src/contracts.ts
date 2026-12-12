import type { WorkspaceRef, AgentRef, ProjectRef, TerminalRef } from "./refs.js";
import type { PluginText } from "./text.js";
import type { JsonValue } from "@getpaseo/protocol/agent-types";
import type { PluginSerializableIcon } from "./icons.js";
import type { PluginRpcContract } from "./rpc.js";

export interface PluginTheme {
  readonly colors: {
    readonly surface0: string;
    readonly surface1: string;
    readonly surface2: string;
    /** Semantic roles supplied by newer hosts; older hosts may omit them. */
    readonly surfaceElevated?: string;
    readonly surfaceBubbleUser?: string;
    readonly surfaceCode?: string;
    readonly foregroundInverse?: string;
    readonly surface3?: string;
    readonly surface4?: string;
    readonly surfaceHover?: string;
    readonly surfaceSelected?: string;
    readonly surfaceSidebar?: string;
    readonly surfaceSidebarHover?: string;
    readonly surfaceSidebarSelected?: string;
    readonly foregroundExtraMuted?: string;
    readonly foregroundSidebarHover?: string;
    readonly foregroundSidebarSelected?: string;
    readonly borderAccent?: string;
    readonly ring?: string;
    readonly border: string;
    readonly foreground: string;
    readonly foregroundMuted: string;
    readonly accent: string;
    readonly accentForeground: string;
    readonly statusSuccess: string;
    readonly statusWarning: string;
    readonly statusDanger: string;
    readonly statusInfo?: string;
  };
}

export type WorkspaceIndicator = "needs_input" | "failed" | "running" | "attention" | "done";

export interface PluginWorkspaceSnapshot {
  readonly ref: WorkspaceRef;
  readonly hostId: string;
  readonly project: ProjectRef;
  readonly pinnedAt: string | null;
  readonly labels: readonly string[];
  readonly background: boolean;
  readonly branch: string | null;
  /** Null when an older host has not supplied the workspace creation time. */
  readonly createdAt: string | null;
  readonly lastPromptAt: string | null;
  readonly parentAgent: AgentRef | null;
  /**
   * The workspace whose agent created this one, on the same host. Null when the host records no
   * parent, as for root workspaces. The parent may be archived, so `useWorkspace` can return null.
   */
  readonly parentWorkspace: WorkspaceRef | null;
  readonly indicator: WorkspaceIndicator;
  readonly indicatorLabel: string | null;
  readonly id: string;
  readonly projectId: string;
  readonly projectDisplayName: string;
  readonly projectRootPath: string;
  readonly directory: string;
  readonly projectKind: "git" | "non_git" | "directory";
  readonly kind: "directory" | "local_checkout" | "checkout" | "worktree";
  readonly name: string;
  readonly title: string | null;
  /** Raw daemon status; prefer indicator for presentation. */
  readonly status: "needs_input" | "failed" | "running" | "attention" | "done";
  readonly statusEnteredAt: string | null;
  readonly archivingAt: string | null;
  readonly diffStat: { readonly additions: number; readonly deletions: number } | null;
  /** Structured data stored on the workspace. */
  readonly metadata: Readonly<Record<string, JsonValue>>;
}

export interface PluginAgentSnapshot {
  readonly ref: AgentRef;
  readonly hostId: string;
  readonly workspace: WorkspaceRef;
  readonly parentAgent: AgentRef | null;
  readonly id: string;
  readonly workspaceId: string;
  readonly provider: string;
  readonly status: "initializing" | "idle" | "running" | "error" | "closed";
  /** Shells and monitors the agent left running after its turn. 0 when none are live. */
  readonly backgroundWork: { readonly count: number };
  /** A helper hidden from tabs, lists and attention. Fixed at creation. */
  readonly background: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastActivityAt: string;
  readonly title: string | null;
  readonly cwd: string;
  readonly model: string | null;
  readonly currentModeId: string | null;
  readonly thinkingOptionId: string | null;
  readonly requiresAttention: boolean;
  readonly attentionReason: "finished" | "error" | "permission" | null;
  readonly parentAgentId: string | null;
  readonly labels: Readonly<Record<string, string>>;
  /** Structured data plugins store on the agent. */
  readonly metadata: Readonly<Record<string, JsonValue>>;
}

export interface PluginThemeColors {
  background: string;
  foreground: string;
  raised: string;
  control: string;
  border: string;
  accent?: string;
  mutedForeground: string;
  ring: string;
  sidebar?: string;
  sidebarHover?: string;
  sidebarSelected?: string;
  surface3?: string;
  surface4?: string;
  foregroundExtraMuted?: string;
  /** Floating panels, independent of the generic raised surface. */
  elevated?: string;
  /** User-message fill, independent of neutral controls. */
  bubbleUser?: string;
  /** Text on strong solid surfaces, independent of accent-button text. */
  foregroundInverse?: string;
  code?: string;
  accentForeground?: string;
  surfaceHover?: string;
  surfaceSelected?: string;
  borderAccent?: string;
  statusSuccess?: string;
  statusWarning?: string;
  statusDanger?: string;
  statusInfo?: string;
}

export interface PluginThemeContribution<Text extends PluginText = string> {
  id: string;
  name: Text;
  appearance: "light" | "dark";
  colors: PluginThemeColors;
}

export interface PluginAttachmentSourceContribution<Text extends PluginText = string> {
  id: string;
  title: Text;
  icon: PluginSerializableIcon;
  pickerTitle: Text;
  searchPlaceholder: Text;
  search: PluginRpcContract;
}

export type PluginTimelineData = JsonValue;

export interface PluginTimelineItem {
  type: "plugin";
  id?: string;
  kind: string;
  version: number;
  data: PluginTimelineData;
}

export interface PluginTimelineTransformResult {
  items: PluginTimelineItem[];
}

export type PluginCleanup = () => void | Promise<void>;

export interface PluginProjectSnapshot {
  readonly ref: ProjectRef;
  readonly hostId: string;
  readonly displayName: string;
  readonly rootPath: string;
  readonly kind: PluginWorkspaceSnapshot["projectKind"];
  readonly iconRevision: string | null;
}

export interface PluginTerminalSnapshot {
  readonly ref: TerminalRef;
  readonly hostId: string;
  readonly workspace: WorkspaceRef;
  readonly title: string;
  readonly isScript: boolean;
  /** Null for terminals owned by workers started before timestamps were tracked. */
  readonly createdAt: string | null;
}
