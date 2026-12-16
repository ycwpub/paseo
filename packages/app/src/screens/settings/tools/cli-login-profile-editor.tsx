import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { settingsStyles } from "@/styles/settings";
import type {
  CliLoginProfileFields,
  CliLoginProfileFormModel,
  CliLoginProfileFormState,
} from "./cli-login-profile-form-model";
import { useCliLoginProfileFormModel } from "./use-cli-login-profile-form-model";
import type { CliLoginProfile } from "@getpaseo/protocol/tools/cli-login-profiles";

type TextFieldName = Exclude<keyof CliLoginProfileFields, "id">;

function CliLoginProfileTextField({
  name,
  monospace,
  model,
  state,
}: {
  name: TextFieldName;
  monospace: boolean;
  model: CliLoginProfileFormModel;
  state: CliLoginProfileFormState;
}) {
  const { t } = useTranslation();
  const onChange = useCallback((value: string) => model.setField(name, value), [model, name]);
  const label = t(`settings.host.tools.cliLogin.${name}`);
  return (
    <Field
      label={label}
      error={
        state.errors[name]
          ? t(`settings.host.tools.cliLogin.validation.${state.errors[name]}`)
          : undefined
      }
    >
      {state.preset === "bytedcli" && name.endsWith("Args") ? (
        <Text selectable style={settingsStyles.rowHint} testID={`cli-login-${name}`}>
          {state.fields[name]}
        </Text>
      ) : (
        <FormTextInput
          initialValue={state.fields[name]}
          onChangeText={onChange}
          autoCapitalize="none"
          autoCorrect={false}
          monospace={monospace}
          accessibilityLabel={label}
          testID={`cli-login-${name}`}
          invalid={Boolean(state.errors[name])}
        />
      )}
    </Field>
  );
}

export function CliLoginProfileEditor(props: {
  serverId: string;
  profile?: CliLoginProfile;
  onSaved: () => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { model, state, save } = useCliLoginProfileFormModel(props);
  const editing = props.profile !== undefined;
  const copy = useCallback((key: string) => t(`settings.host.tools.cliLogin.${key}`), [t]);
  const handleSave = useCallback(() => void save(), [save]);
  const setId = useCallback((value: string) => model.setField("id", value), [model]);
  const selectBytedcli = useCallback(() => model.setPreset("bytedcli"), [model]);
  const selectCustom = useCallback(() => model.setPreset("custom"), [model]);
  const { onClose } = props;
  const footer = useMemo(
    () => (
      <View style={styles.actions}>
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
    [copy, state.canSave, state.busy, onClose, handleSave],
  );

  return (
    <SettingsSection title={copy(editing ? "editTitle" : "createTitle")}>
      <View key={state.preset} style={styles.content} testID="cli-login-profile-editor">
        {!state.connected ? <Alert variant="warning" description={copy("offline")} /> : null}
        {state.unsupported ? (
          <Alert variant="warning" description={copy("bytedcliUnsupported")} />
        ) : null}
        {state.error ? <Alert variant="error" description={state.error} /> : null}
        <Field label={copy("preset")}>
          <View style={styles.presets}>
            <Button
              variant={state.preset === "bytedcli" ? "default" : "outline"}
              disabled={Boolean(state.busy)}
              onPress={selectBytedcli}
            >
              {copy("bytedcliPreset")}
            </Button>
            <Button
              variant={state.preset === "custom" ? "default" : "outline"}
              disabled={Boolean(state.busy)}
              onPress={selectCustom}
            >
              {copy("customPreset")}
            </Button>
          </View>
        </Field>
        <Field
          label={copy("id")}
          error={state.errors.id ? copy(`validation.${state.errors.id}`) : undefined}
        >
          <FormTextInput
            initialValue={state.fields.id}
            onChangeText={setId}
            editable={!state.idLocked}
            autoCapitalize="none"
            autoCorrect={false}
            monospace
            accessibilityLabel={copy("id")}
            testID="cli-login-id"
            invalid={Boolean(state.errors.id)}
          />
        </Field>
        <CliLoginProfileTextField name="name" monospace={false} model={model} state={state} />
        <CliLoginProfileTextField name="command" monospace model={model} state={state} />
        <Text style={settingsStyles.rowHint}>
          {copy(state.preset === "bytedcli" ? "bytedcliHint" : "argsHint")}
        </Text>
        <CliLoginProfileTextField name="statusArgs" monospace model={model} state={state} />
        <CliLoginProfileTextField name="loginArgs" monospace model={model} state={state} />
        <CliLoginProfileTextField name="refreshArgs" monospace model={model} state={state} />
        <CliLoginProfileTextField name="credentialArgs" monospace model={model} state={state} />
        {state.preset === "bytedcli" ? (
          <Field label={copy("completeCommand")}>
            <Text selectable style={settingsStyles.rowHint}>
              --no-auto-upgrade --json auth login --complete &lt;{copy("completionCode")}&gt;
            </Text>
          </Field>
        ) : null}
        {state.saved ? <Text style={settingsStyles.rowTitle}>{copy("saved")}</Text> : null}
      </View>
      {footer}
    </SettingsSection>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { gap: theme.spacing[4] },
  presets: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[3] },
  actions: {
    marginTop: theme.spacing[4],
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: theme.spacing[3],
  },
}));
