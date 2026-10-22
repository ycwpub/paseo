import type { ComboboxOption } from "@/components/ui/combobox";
import type { ProjectHostEntry } from "@/utils/projects";

interface ContextProject {
  hosts: readonly (Pick<
    ProjectHostEntry,
    "serverId" | "projectId" | "projectName" | "projectCustomName"
  > & {
    workspaces: readonly { id: string; name: string; title?: string }[];
  })[];
}

export interface SecurityHistoryContextDirectory {
  projects: ComboboxOption[];
  workspaces: (ComboboxOption & { projectId: string })[];
}

export function buildSecurityHistoryContextDirectory(
  projects: readonly ContextProject[],
  serverId: string,
): SecurityHistoryContextDirectory {
  const projectOptions = new Map<string, ComboboxOption>();
  const workspaceOptions = new Map<string, ComboboxOption & { projectId: string }>();
  for (const project of projects) {
    for (const host of project.hosts) {
      if (host.serverId !== serverId) continue;
      const label = host.projectCustomName ?? host.projectName;
      projectOptions.set(host.projectId, {
        id: host.projectId,
        label,
        description: host.projectId,
      });
      for (const workspace of host.workspaces) {
        workspaceOptions.set(workspace.id, {
          id: workspace.id,
          label: workspace.title ?? workspace.name,
          description: `${label} · ${workspace.id}`,
          projectId: host.projectId,
        });
      }
    }
  }
  return { projects: [...projectOptions.values()], workspaces: [...workspaceOptions.values()] };
}

export function securityHistoryWorkspaceOptions(
  directory: SecurityHistoryContextDirectory,
  projectId: string,
): ComboboxOption[] {
  return [
    { id: "", label: "全部 Workspace" },
    ...directory.workspaces.filter((workspace) => !projectId || workspace.projectId === projectId),
  ];
}

export function securityHistoryContextLabel(
  id: string | undefined,
  options: readonly ComboboxOption[],
  emptyLabel: string,
): string {
  if (!id) return emptyLabel;
  return options.find((option) => option.id === id)?.label ?? id;
}
