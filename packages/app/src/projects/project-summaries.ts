import {
  buildProjects,
  type ProjectHost,
  type ProjectHostEntry,
  type ProjectSummary,
} from "@/utils/projects";

export interface LifecycleProjectHostEntry extends ProjectHostEntry {
  projectArchivedAt?: string | null;
}
export interface LifecycleProjectSummary extends ProjectSummary {
  hosts: LifecycleProjectHostEntry[];
}

export function buildLifecycleProjects(input: {
  hosts: ProjectHost[];
  includeArchived?: boolean;
}): { projects: LifecycleProjectSummary[] } {
  const descriptors = new Map(
    input.hosts.flatMap((host) =>
      host.projects.map(
        (project) => [JSON.stringify([host.serverId, project.projectId]), project] as const,
      ),
    ),
  );
  // The shared projection is active-only. History uses the same grouping algorithm over all records.
  const hosts = input.includeArchived
    ? input.hosts.map((host) => ({
        ...host,
        projects: host.projects.map((project) => ({ ...project, projectArchivedAt: null })),
      }))
    : input.hosts;
  const result = buildProjects({ hosts });
  return {
    projects: result.projects.map((project) =>
      Object.assign({}, project, {
        hosts: project.hosts.map((host) => ({
          ...host,
          projectArchivedAt: descriptors.get(JSON.stringify([host.serverId, host.projectId]))
            ?.projectArchivedAt,
        })),
      }),
    ),
  };
}
