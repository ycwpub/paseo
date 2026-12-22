import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/contexts/toast-context";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { confirmDialog } from "@/utils/confirm-dialog";
import {
  getProjectLifecycleReadiness,
  runProjectLifecycle,
  type LifecycleProject,
  type ProjectLifecycleAction,
  type ProjectLifecycleOutcome,
} from "./project-lifecycle";

export function buildProjectLifecycleWorkspacesMap(project: LifecycleProject) {
  const sessions = useSessionStore.getState().sessions;
  return new Map(
    project.hosts.map((host) => [
      JSON.stringify([host.serverId, host.projectId]),
      Array.from(sessions[host.serverId]?.workspaces.values() ?? []).filter(
        (workspace) => workspace.projectId === host.projectId,
      ),
    ]),
  );
}

export function applyProjectLifecycleCompletion(input: {
  action: ProjectLifecycleAction;
  target: { serverId: string; projectId: string };
  workspacesByTarget: ReturnType<typeof buildProjectLifecycleWorkspacesMap>;
  runtime: ReturnType<typeof getHostRuntimeStore>;
}) {
  for (const workspace of input.workspacesByTarget.get(
    JSON.stringify([input.target.serverId, input.target.projectId]),
  ) ?? []) {
    const key = `${input.target.serverId}:${workspace.id}`;
    const layout = useWorkspaceLayoutStore.getState();
    if (input.action === "delete") layout.purgeWorkspace(key);
    if (input.action === "archive") layout.retainArchivedWorkspaceTabs(key);
  }
  useSessionStore.getState().bumpHistorySyncGeneration(input.target.serverId);
  void input.runtime.refreshDirectories(input.target.serverId).catch(() => undefined);
}

export function useProjectLifecycle(project: (LifecycleProject & { projectName: string }) | null) {
  const { t } = useTranslation();
  const toast = useToast();
  const lock = useRef(false);
  const [pending, setPending] = useState<ProjectLifecycleAction | null>(null);
  const run = useCallback(
    async (action: ProjectLifecycleAction): Promise<boolean> => {
      if (!project || lock.current) return false;
      lock.current = true;
      setPending(action);
      const runtime = getHostRuntimeStore();
      const input = { project, getClient: (serverId: string) => runtime.getClient(serverId) };
      const report = (
        outcome: Exclude<ProjectLifecycleOutcome, { kind: "completed" } | { kind: "ready" }>,
      ) => {
        toast.error(
          t(`projectLifecycle.errors.${outcome.kind}`, { hosts: outcome.serverIds.join(", ") }),
        );
      };
      try {
        const readiness = getProjectLifecycleReadiness(input);
        if (readiness.kind !== "ready") {
          report(readiness);
          return false;
        }
        const paths = project.hosts
          .map((host) => `${host.serverId}: ~/.paseo/projects/${host.projectId}`)
          .join("\n");
        const confirmed = await confirmDialog({
          title: t(`projectLifecycle.${action}Title`),
          message: t(`projectLifecycle.${action}Message`, {
            projectName: project.projectName,
            paths,
          }),
          confirmLabel: t(`projectLifecycle.${action}`),
          cancelLabel: t("common.actions.cancel"),
          destructive: action === "delete",
        });
        if (!confirmed) return false;
        const workspacesByTarget = buildProjectLifecycleWorkspacesMap(project);
        const outcome = await runProjectLifecycle({
          ...input,
          action,
          onCompleted: (target) =>
            applyProjectLifecycleCompletion({ action, target, workspacesByTarget, runtime }),
        });
        if (outcome.kind !== "completed") {
          report(outcome);
          return false;
        }
        return true;
      } catch (error) {
        toast.error(
          error instanceof Error ? error.message : t("projectLifecycle.errors.unavailable"),
        );
        return false;
      } finally {
        lock.current = false;
        setPending(null);
      }
    },
    [project, t, toast],
  );
  const archive = useCallback(() => run("archive"), [run]);
  const restore = useCallback(() => run("restore"), [run]);
  const deleteProject = useCallback(() => run("delete"), [run]);
  return { pending, archive, restore, delete: deleteProject };
}
