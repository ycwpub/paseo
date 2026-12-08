import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { settingsStyles } from "@/styles/settings";
import type {
  ScriptToolFields,
  ScriptToolFormModel,
  ScriptToolFormState,
} from "./script-tool-form-model";
import { useScriptToolFormModel } from "./use-script-tool-form-model";

const typeOptions = [
  { value: "bash" as const, label: "Bash" },
  { value: "python" as const, label: "Python" },
];

function ScriptToolTextField({
  name,
  lines,
  monospace,
  model,
  state,
}: {
  name: Exclude<keyof ScriptToolFields, "type">;
  lines?: number;
  monospace: boolean;
  model: ScriptToolFormModel;
  state: ScriptToolFormState;
}) {
  const { t } = useTranslation();
  const onChange = useCallback((value: string) => model.setField(name, value), [model, name]);
  const label = t(`settings.host.tools.script.${name}`);
  return (
    <Field
      label={label}
      error={
        state.errors[name]
          ? t(`settings.host.tools.script.validation.${state.errors[name]}`)
          : undefined
      }
    >
      <FormTextInput
        initialValue={state.fields[name]}
        resetKey={name === "code" ? state.codeRevision : undefined}
        onChangeText={onChange}
        editable={name !== "id" || !state.idLocked}
        autoCapitalize="none"
        autoCorrect={false}
        multiline={lines !== undefined}
        numberOfLines={lines}
        monospace={monospace}
        accessibilityLabel={label}
        testID={`script-tool-${name}`}
        invalid={Boolean(state.errors[name])}
      />
    </Field>
  );
}

export function ScriptToolEditor(props: {
  serverId: string;
  id?: string;
  onSaved: () => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { model, state, save, deleteTool } = useScriptToolFormModel(props);
  const editing = props.id !== undefined || state.version !== null;
  const copy = useCallback((key: string) => t(`settings.host.tools.script.${key}`), [t]);
  const field = (
    key: Exclude<keyof ScriptToolFields, "type">,
    lines?: number,
    monospace = false,
  ) => (
    <ScriptToolTextField
      key={key}
      name={key}
      lines={lines}
      monospace={monospace}
      model={model}
      state={state}
    />
  );
  const handleSave = useCallback(() => void save(), [save]);
  const handleRun = useCallback(() => void model.run(), [model]);
  const handleLoad = useCallback(() => void model.load(), [model]);
  const setType = useCallback(
    (value: ScriptToolFields["type"]) => model.setField("type", value),
    [model],
  );
  const handleDelete = useCallback(
    () =>
      void deleteTool({
        title: copy("delete"),
        message: t("settings.host.tools.script.deleteConfirm", { id: state.fields.id }),
        confirmLabel: copy("delete"),
        cancelLabel: copy("cancel"),
        destructive: true,
      }),
    [copy, deleteTool, state.fields.id, t],
  );
  const { onClose } = props;
  const footer = useMemo(
    () => (
      <View style={styles.actions}>
        {editing ? (
          <Button
            variant="destructive"
            disabled={!state.canDelete}
            loading={state.busy === "delete"}
            onPress={handleDelete}
          >
            {copy("delete")}
          </Button>
        ) : null}
        <Button onPress={onClose}>{copy("cancel")}</Button>
        <Button
          variant="default"
          disabled={!state.canSave}
          loading={state.busy === "save"}
          onPress={handleSave}
        >
          {copy("save")}
        </Button>
      </View>
    ),
    [copy, editing, state.canDelete, state.canSave, state.busy, onClose, handleDelete, handleSave],
  );

  return (
    <SettingsSection title={copy(editing ? "editTitle" : "createTitle")}>
      <View style={styles.content} testID="script-tool-editor">
        {!state.connected ? <Alert variant="warning" description={copy("offline")} /> : null}
        {!state.supported ? <Alert variant="warning" description={copy("unsupported")} /> : null}
        {state.error ? <Alert variant="error" description={state.error} /> : null}
        {state.resolution !== "complete" ? (
          <>
            <Text style={settingsStyles.rowHint}>{copy("inspecting")}</Text>
            {state.resolution === "error" ? (
              <Button disabled={!state.connected || !state.supported} onPress={handleLoad}>
                {copy("retry")}
              </Button>
            ) : null}
          </>
        ) : (
          <>
            {field("id", undefined, true)}
            {field("name")}
            {field("description", 2)}
            <Field label={copy("type")}>
              <SegmentedControl
                value={state.fields.type}
                onValueChange={setType}
                options={typeOptions}
              />
            </Field>
            <Button onPress={model.useTemplate}>{copy("template")}</Button>
            {field("code", 10, true)}
            <Text style={settingsStyles.rowHint}>{copy("ioContract")}</Text>
            {field("inputSchema", 5, true)}
            {field("outputSchema", 5, true)}
            {field("timeoutMs", undefined, true)}
            {state.saved ? <Text style={settingsStyles.rowTitle}>{copy("saved")}</Text> : null}
            <Field
              label={copy("testInput")}
              error={state.testInputError ? copy(`validation.${state.testInputError}`) : undefined}
            >
              <FormTextInput
                initialValue={state.testInput}
                onChangeText={model.setTestInput}
                multiline
                numberOfLines={4}
                monospace
                autoCapitalize="none"
                autoCorrect={false}
                accessibilityLabel={copy("testInput")}
                testID="script-tool-test-input"
                invalid={Boolean(state.testInputError)}
              />
            </Field>
            <Text style={settingsStyles.rowHint}>{copy("savedOnly")}</Text>
            <Button disabled={!state.canRun} loading={state.busy === "run"} onPress={handleRun}>
              {copy("run")}
            </Button>
            {state.result ? (
              <View style={styles.content}>
                {state.result.error ? (
                  <Alert
                    variant="error"
                    description={state.result.error}
                    testID="script-tool-run-error"
                  />
                ) : null}
                <Field label={copy("output")}>
                  <Text selectable style={styles.code} testID="script-tool-output">
                    {state.result.output === undefined
                      ? copy("noOutput")
                      : JSON.stringify(state.result.output, null, 2)}
                  </Text>
                </Field>
                <Field label="stdout">
                  <Text selectable style={styles.code} testID="script-tool-stdout">
                    {state.result.stdout}
                  </Text>
                </Field>
                <Field label="stderr">
                  <Text selectable style={styles.code} testID="script-tool-stderr">
                    {state.result.stderr}
                  </Text>
                </Field>
                <Field label={copy("exitCode")}>
                  <Text selectable style={styles.code} testID="script-tool-exit-code">
                    {state.result.exitCode}
                  </Text>
                </Field>
              </View>
            ) : null}
          </>
        )}
      </View>
      {footer}
    </SettingsSection>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { gap: theme.spacing[4] },
  actions: {
    marginTop: theme.spacing[4],
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: theme.spacing[3],
  },
  code: {
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.sm,
  },
}));
