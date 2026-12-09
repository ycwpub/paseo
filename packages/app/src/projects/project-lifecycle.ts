export type ProjectLifecycleAction = "archive" | "restore" | "delete";
export interface ProjectLifecycleTarget {
  serverId: string;
  projectId: string;
}
export interface LifecycleProject {
  hosts: readonly ProjectLifecycleTarget[];
}

/** Only lifecycle RPCs are exposed here; restoring a project never starts runtime. */
export interface ProjectLifecycleClient {
  readonly isConnected: boolean;
  getLastServerInfoMessage: () => { features?: { projectLifecycle?: boolean } } | null;
  archiveProject: (projectId: string) => Promise<unknown>;
  restoreProject: (projectId: string) => Promise<unknown>;
  removeProject: (projectId: string) => Promise<unknown>;
}

interface LifecycleInput {
  project: LifecycleProject;
  getClient: (serverId: string) => ProjectLifecycleClient | null;
}
export type ProjectLifecycleReadiness =
  | { kind: "ready"; targets: Array<ProjectLifecycleTarget & { client: ProjectLifecycleClient }> }
  | { kind: "host_disconnected" | "needs_host_update" | "unavailable"; serverIds: string[] };
export type ProjectLifecycleOutcome =
  | Exclude<ProjectLifecycleReadiness, { kind: "ready" }>
  | { kind: "completed"; serverIds: string[] }
  | { kind: "failed"; serverIds: string[]; completedServerIds: string[] };

export function getProjectLifecycleReadiness(input: LifecycleInput): ProjectLifecycleReadiness {
  const targets: Array<ProjectLifecycleTarget & { client: ProjectLifecycleClient }> = [];
  const disconnected: string[] = [];
  const unsupported: string[] = [];
  const seen = new Set<string>();
  for (const host of input.project.hosts) {
    const key = JSON.stringify([host.serverId, host.projectId]);
    if (seen.has(key)) continue;
    seen.add(key);
    const client = input.getClient(host.serverId);
    if (!client?.isConnected) disconnected.push(host.serverId);
    else if (client.getLastServerInfoMessage()?.features?.projectLifecycle !== true)
      unsupported.push(host.serverId);
    else targets.push({ ...host, client });
  }
  if (disconnected.length)
    return { kind: "host_disconnected", serverIds: [...new Set(disconnected)] };
  if (unsupported.length)
    return { kind: "needs_host_update", serverIds: [...new Set(unsupported)] };
  if (!targets.length) return { kind: "unavailable", serverIds: [] };
  return { kind: "ready", targets };
}

export async function runProjectLifecycle(
  input: LifecycleInput & {
    action: ProjectLifecycleAction;
    onCompleted?: (target: ProjectLifecycleTarget) => void;
  },
): Promise<ProjectLifecycleOutcome> {
  const readiness = getProjectLifecycleReadiness(input);
  if (readiness.kind !== "ready") return readiness;
  const method = {
    archive: "archiveProject",
    restore: "restoreProject",
    delete: "removeProject",
  } as const;
  const results = await Promise.allSettled(
    readiness.targets.map(async (target) => {
      await target.client[method[input.action]](target.projectId);
      input.onCompleted?.(target);
    }),
  );
  const failed: string[] = [];
  const completed: string[] = [];
  results.forEach((result, index) => {
    const serverId = readiness.targets[index]!.serverId;
    (result.status === "fulfilled" ? completed : failed).push(serverId);
  });
  return failed.length
    ? {
        kind: "failed",
        serverIds: [...new Set(failed)],
        completedServerIds: [...new Set(completed)],
      }
    : { kind: "completed", serverIds: [...new Set(completed)] };
}
