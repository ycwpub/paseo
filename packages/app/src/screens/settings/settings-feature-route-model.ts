import type { SettingsView } from "@/navigation/settings-feature-navigation";
import type { HostSectionSlug } from "@/utils/host-feature-routes";

const HOST_SECTION_ENTRIES: Partial<Record<HostSectionSlug, HostSectionSlug>> = {
  relay: "connections",
  daemon: "host",
  "agent-profiles": "agents",
  "pair-device": "devices",
  processes: "system-processes",
};

// oxlint-disable-next-line complexity -- Explicit route cases preserve which settings views own a host.
export function getSettingsViewServerId(view: SettingsView): string | null {
  switch (view.kind) {
    case "host":
    case "project":
    case "project-knowledge":
    case "project-lark-groups":
    case "project-lark-group":
    case "memory":
    case "memory-page":
    case "resource-sync":
    case "assistant":
    case "assistant-memory":
    case "team":
    case "instruction-templates":
    case "instruction-template":
    case "mcp-server":
    case "skill":
    case "script-tool":
    case "process-editor":
    case "usage-budget":
    case "token-statistics":
    case "model-scenario":
    case "model-gateway":
    case "model-aggregator":
    case "model-aggregator-target":
    case "model-api":
      return view.serverId;
    default:
      return null;
  }
}

const DETAIL_HOST_SECTIONS: Partial<Record<SettingsView["kind"], HostSectionSlug>> = {
  "process-editor": "system-processes",
  "usage-budget": "usage",
  "token-statistics": "usage",
  "model-scenario": "providers",
  "model-gateway": "providers",
  "model-aggregator": "providers",
  "model-aggregator-target": "providers",
  "model-api": "providers",
};

export function getHostSectionAfterHostSwitch(view: SettingsView): HostSectionSlug | null {
  if (view.kind === "host") {
    return HOST_SECTION_ENTRIES[view.section] ?? view.section;
  }
  if (
    view.kind === "project" ||
    view.kind === "project-knowledge" ||
    view.kind === "project-lark-groups" ||
    view.kind === "project-lark-group"
  ) {
    return "projects";
  }
  if (view.kind === "memory") {
    return view.projectId ? "projects" : "memory";
  }
  if (view.kind === "memory-page") {
    return "memory";
  }
  if (view.kind === "resource-sync") {
    return "connections";
  }
  if (view.kind === "assistant" || view.kind === "assistant-memory" || view.kind === "team") {
    return "assistants";
  }
  if (view.kind === "instruction-templates" || view.kind === "instruction-template") {
    return "agents";
  }
  if (view.kind === "mcp-server") {
    return "mcp";
  }
  if (view.kind === "skill") {
    return "skills";
  }
  if (view.kind === "script-tool") {
    return "tools";
  }
  return DETAIL_HOST_SECTIONS[view.kind] ?? null;
}
