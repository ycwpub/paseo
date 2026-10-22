import { useCallback, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { ComboboxTrigger } from "@/components/ui/combobox-trigger";
import { settingsStyles } from "@/styles/settings";
import {
  securityHistoryContextLabel,
  securityHistoryWorkspaceOptions,
  type SecurityHistoryContextDirectory,
} from "./security-request-history-context-model";

function ContextPicker(props: {
  label: string;
  value: string;
  options: ComboboxOption[];
  onSelect(id: string): void;
}) {
  const anchorRef = useRef<View>(null);
  const [open, setOpen] = useState(false);
  const show = useCallback(() => setOpen(true), []);
  const label = securityHistoryContextLabel(props.value, props.options, `全部 ${props.label}`);
  return (
    <View style={styles.field}>
      <Text style={settingsStyles.rowHint}>{props.label}</Text>
      <ComboboxTrigger
        ref={anchorRef}
        block
        accessibilityRole="button"
        accessibilityLabel={`筛选 ${props.label}`}
        onPress={show}
        style={styles.trigger}
      >
        <Text numberOfLines={1} style={styles.label}>
          {label}
        </Text>
      </ComboboxTrigger>
      <Combobox
        anchorRef={anchorRef}
        open={open}
        onOpenChange={setOpen}
        title={`选择 ${props.label}`}
        options={props.options}
        value={props.value}
        onSelect={props.onSelect}
        searchable
        searchPlaceholder={`${props.label} 名称或 ID`}
        allowCustomValue
        customValuePrefix="使用 ID"
        customValueDescription={`查询此 ${props.label} 的历史记录`}
      />
    </View>
  );
}

export function SecurityRequestHistoryContextFilters(props: {
  directory: SecurityHistoryContextDirectory;
  scope: "global" | "project";
  projectId: string;
  workspaceId: string;
  onProjectChange(id: string): void;
  onWorkspaceChange(id: string): void;
}) {
  const projectOptions = useMemo(
    () => [{ id: "", label: "全部 Project" }, ...props.directory.projects],
    [props.directory.projects],
  );
  const workspaceOptions = useMemo(
    () => securityHistoryWorkspaceOptions(props.directory, props.projectId),
    [props.directory, props.projectId],
  );
  return (
    <>
      {props.scope === "global" ? (
        <ContextPicker
          label="Project"
          value={props.projectId}
          options={projectOptions}
          onSelect={props.onProjectChange}
        />
      ) : (
        <View style={styles.field}>
          <Text style={settingsStyles.rowHint}>Project</Text>
          <Text selectable style={styles.fixedProject}>
            {securityHistoryContextLabel(props.projectId, props.directory.projects, "当前 Project")}
          </Text>
        </View>
      )}
      <ContextPicker
        label="Workspace"
        value={props.workspaceId}
        options={workspaceOptions}
        onSelect={props.onWorkspaceChange}
      />
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  field: { flex: 1, gap: theme.spacing[1], minWidth: 190 },
  trigger: {
    borderColor: theme.colors.border,
    borderWidth: 1,
    borderRadius: theme.borderRadius.md,
    padding: theme.spacing[2],
    minHeight: 36,
  },
  label: { color: theme.colors.foreground, fontSize: theme.fontSize.sm, flex: 1 },
  fixedProject: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    padding: theme.spacing[2],
    minHeight: 36,
  },
}));
