import { useCallback, useMemo } from "react";
import { ScrollView, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useProjectLifecycle } from "@/projects/use-project-lifecycle";
import type {
  LifecycleProjectHostEntry as ProjectHostEntry,
  LifecycleProjectSummary as ProjectSummary,
} from "@/projects/project-summaries";

function ArchivedProjectRow({
  project,
  host,
  onViewHistory,
}: {
  project: ProjectSummary;
  host: ProjectHostEntry;
  onViewHistory: (projectViewKey: string, serverId: string) => void;
}) {
  const { t } = useTranslation();
  const target = useMemo(
    () => ({ projectName: project.projectName, hosts: [host] }),
    [project.projectName, host],
  );
  const {
    restore: restoreArchivedProject,
    delete: deleteArchivedProject,
    pending,
  } = useProjectLifecycle(target);
  const view = useCallback(
    () => onViewHistory(project.viewKey, host.serverId),
    [onViewHistory, project.viewKey, host.serverId],
  );
  const restore = useCallback(() => {
    void restoreArchivedProject();
  }, [restoreArchivedProject]);
  const deleteProject = useCallback(() => {
    void deleteArchivedProject();
  }, [deleteArchivedProject]);
  const key = `${host.serverId}:${host.projectId}`;
  return (
    <View style={styles.row} testID={`history-project-row-${key}`}>
      <View style={styles.heading}>
        <Text style={styles.name}>{project.projectName}</Text>
        <Text style={styles.host}>{host.serverName}</Text>
      </View>
      <View style={styles.actions}>
        <Button size="sm" variant="outline" testID={`history-project-view-${key}`} onPress={view}>
          {t("projectLifecycle.viewHistory")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          testID={`history-project-restore-${key}`}
          disabled={pending !== null}
          loading={pending === "restore"}
          onPress={restore}
        >
          {t("projectLifecycle.restore")}
        </Button>
        <Button
          size="sm"
          variant="destructive"
          testID={`history-project-delete-${key}`}
          disabled={pending !== null}
          loading={pending === "delete"}
          onPress={deleteProject}
        >
          {t("projectLifecycle.delete")}
        </Button>
      </View>
    </View>
  );
}

export function ArchivedProjectList({
  projects,
  serverId,
  selectedProject,
  onViewHistory,
}: {
  projects: readonly ProjectSummary[];
  serverId: string | null;
  selectedProject: string | null;
  onViewHistory: (projectViewKey: string, serverId: string) => void;
}) {
  const { t } = useTranslation();
  const rows = projects.flatMap((project) =>
    selectedProject && project.viewKey !== selectedProject
      ? []
      : project.hosts
          .filter(
            (host) => host.projectArchivedAt != null && (!serverId || host.serverId === serverId),
          )
          .map((host) => ({ project, host })),
  );
  if (!rows.length) return null;
  return (
    <View style={styles.container} testID="history-archived-projects">
      <Text style={styles.title}>{t("projectLifecycle.archivedProjects")}</Text>
      <ScrollView style={styles.list}>
        {rows.map(({ project, host }) => (
          <ArchivedProjectRow
            key={`${host.serverId}:${host.projectId}`}
            project={project}
            host={host}
            onViewHistory={onViewHistory}
          />
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    paddingHorizontal: theme.spacing[3],
    paddingTop: theme.spacing[4],
    gap: theme.spacing[2],
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
  },
  list: { maxHeight: 240 },
  row: {
    paddingVertical: theme.spacing[2],
    gap: theme.spacing[2],
    borderBottomWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
  },
  heading: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2] },
  name: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  host: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2] },
}));
