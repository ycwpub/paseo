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
  CliLoginProfileFields,
  CliLoginProfileFormModel,
  CliLoginProfileFormState,
} from "./cli-login-profile-form-model";
import { useCliLoginProfileFormModel } from "./use-cli-login-profile-form-model";
import type { CliLoginProfile } from "@getpaseo/protocol/tools/cli-login-profiles";

type TextFieldName = Exclude<keyof CliLoginProfileFields, "id" | "adapter">;
const ADAPTER_ARGS_HINT = {
  generic: "genericArgsHint",
  bytedcli: "bytedcliArgsHint",
  custom: "argsHint",
} as const;

const EXAMPLE_SCRIPT = `let input = "";
for await (const chunk of process.stdin) input += chunk;
const result = JSON.parse(input);
const data = JSON.parse(result.stdout);
const authenticated = data.logged_in === true;
console.log(JSON.stringify({
  loginState: authenticated ? "authenticated" : "unauthenticated",
  summary: authenticated ? "已登录\\n账号：" + data.user : "未登录"
}));`;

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
      <FormTextInput
        key={`${name}:${state.fields.adapter}:${name === "customAdapterCode" ? state.codeResetKey : 0}`}
        initialValue={state.fields[name]}
        onChangeText={onChange}
        editable={!state.busy && !(state.argsLocked && name.endsWith("Args"))}
        multiline={name === "customAdapterCode"}
        numberOfLines={name === "customAdapterCode" ? 10 : undefined}
        autoCapitalize="none"
        autoCorrect={false}
        monospace={monospace}
        accessibilityLabel={label}
        testID={`cli-login-${name}`}
        invalid={Boolean(state.errors[name])}
      />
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
  const setAdapter = useCallback(
    (value: CliLoginProfileFields["adapter"]) => model.setField("adapter", value),
    [model],
  );
  const useExample = useCallback(() => model.useExampleScript(EXAMPLE_SCRIPT), [model]);
  const adapterOptions = useMemo(
    () =>
      (["generic", "bytedcli", "custom"] as const).map((value) => ({
        value,
        label: copy(`adapters.${value}`),
        disabled: Boolean(state.busy),
        testID: `cli-login-adapter-${value}`,
      })),
    [copy, state.busy],
  );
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
      <View style={styles.content} testID="cli-login-profile-editor">
        {!state.connected ? <Alert variant="warning" description={copy("offline")} /> : null}
        {state.unsupported ? (
          <Alert
            variant="warning"
            description={copy(
              state.fields.adapter === "custom"
                ? "customAdapterUnsupported"
                : "loginMethodUnsupported",
            )}
          />
        ) : null}
        {state.error ? <Alert variant="error" description={state.error} /> : null}
        <Field
          label={copy("id")}
          error={state.errors.id ? copy(`validation.${state.errors.id}`) : undefined}
        >
          <FormTextInput
            initialValue={state.fields.id}
            onChangeText={setId}
            editable={!state.idLocked && !state.busy}
            autoCapitalize="none"
            autoCorrect={false}
            monospace
            accessibilityLabel={copy("id")}
            testID="cli-login-id"
            invalid={Boolean(state.errors.id)}
          />
        </Field>
        <CliLoginProfileTextField name="name" monospace={false} model={model} state={state} />
        <Field label={copy("adapter")}>
          <SegmentedControl
            options={adapterOptions}
            value={state.fields.adapter}
            onValueChange={setAdapter}
            fill
            testID="cli-login-adapter"
          />
        </Field>
        <CliLoginProfileTextField name="command" monospace model={model} state={state} />
        <Text style={settingsStyles.rowHint}>{copy(ADAPTER_ARGS_HINT[state.fields.adapter])}</Text>
        <CliLoginProfileTextField name="statusArgs" monospace model={model} state={state} />
        <CliLoginProfileTextField name="loginArgs" monospace model={model} state={state} />
        <CliLoginProfileTextField name="refreshArgs" monospace model={model} state={state} />
        <CliLoginProfileTextField name="credentialArgs" monospace model={model} state={state} />
        {state.fields.adapter === "custom" ? (
          <View style={styles.content}>
            <CliLoginProfileTextField
              name="customAdapterName"
              monospace={false}
              model={model}
              state={state}
            />
            <Text style={settingsStyles.rowHint}>{copy("customAdapterContract")}</Text>
            <Button onPress={useExample} disabled={Boolean(state.busy)} variant="outline">
              {copy("useAdapterExample")}
            </Button>
            <CliLoginProfileTextField
              name="customAdapterCode"
              monospace
              model={model}
              state={state}
            />
          </View>
        ) : null}
        {state.saved ? <Text style={settingsStyles.rowTitle}>{copy("saved")}</Text> : null}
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
}));
