import { useMemo } from "react";
import equal from "fast-deep-equal";
import { useStoreWithEqualityFn } from "zustand/traditional";
import { useProjects, type UseProjectsResult, type UseProjectsOptions } from "@/hooks/use-projects";
import { useHosts } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { buildLifecycleProjects, type LifecycleProjectSummary } from "./project-summaries";

export function useLifecycleProjects(
  options: UseProjectsOptions & { includeArchived?: boolean } = {},
): Omit<UseProjectsResult, "projects"> & { projects: LifecycleProjectSummary[] } {
  const active = useProjects(options);
  const includeArchived = options.includeArchived ?? false;
  const enabled = options.enabled ?? true;
  const hosts = useHosts();
  const select = useMemo(
    () => (state: ReturnType<typeof useSessionStore.getState>) =>
      !includeArchived || !enabled
        ? []
        : hosts.map((host) => ({
            serverId: host.serverId,
            serverName: host.label,
            isOnline: state.sessions[host.serverId]?.client?.isConnected === true,
            projects: Array.from(state.sessions[host.serverId]?.projects.values() ?? []),
            workspaces: Array.from(state.sessions[host.serverId]?.workspaces.values() ?? []),
          })),
    [enabled, hosts, includeArchived],
  );
  const replicas = useStoreWithEqualityFn(useSessionStore, select, equal);
  const projects = useMemo(
    () =>
      includeArchived
        ? buildLifecycleProjects({ hosts: replicas, includeArchived: true }).projects
        : active.projects,
    [active.projects, includeArchived, replicas],
  );
  return { ...active, projects };
}
