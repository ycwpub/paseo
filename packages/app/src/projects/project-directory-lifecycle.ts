import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";

type ProjectListOptions = Exclude<Parameters<DaemonClient["listProjects"]>[0], string | undefined>;

export function listLifecycleProjectDirectory<Result>(
  client: {
    getLastServerInfoMessage: () => { features?: { projectLifecycle?: boolean } } | null;
    listProjects: (options?: ProjectListOptions) => Promise<Result>;
  },
  options?: ProjectListOptions,
): Promise<Result> {
  return client.listProjects(
    client.getLastServerInfoMessage()?.features?.projectLifecycle === true
      ? { ...options, includeArchived: true }
      : options,
  );
}
