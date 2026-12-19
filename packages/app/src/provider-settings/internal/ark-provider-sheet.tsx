import { useCallback, useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import {
  ARK_PROVIDER_TYPES,
  ARK_WIRE_APIS,
  type ArkConnection,
  type ArkProviderType,
  type WireApi,
} from "@getpaseo/protocol/ark-models";
import { ArkEditorFrame, type ArkEditorPresentation } from "./ark-editor-frame";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SelectField } from "@/components/ui/select-field";
import { useHosts } from "@/runtime/host-runtime";
import { useArkProviderForm } from "./ark-connection-form";
import type { ArkConnectionResult } from "@getpaseo/protocol/ark-models";
import { ArkDiagnostic } from "./ark-diagnostic";
import { ModelManagementUpgrade } from "./model-management-capability";
import type { ProviderSheetFrame } from "./sheet-frame";

export interface ArkProviderSheetProps {
  serverId: string;
  visible: boolean;
  connection?: ArkConnection;
  onClose: () => void;
  onSaved: (result: ArkConnectionResult, refreshFailed?: boolean) => void;
  frame?: ProviderSheetFrame;
  children?: ReactNode;
  presentation?: ArkEditorPresentation;
}

export function ArkProviderSheet(props: ArkProviderSheetProps) {
  return props.visible ? (
    <ArkProviderEditor
      key={`${props.serverId}:${props.connection?.id ?? "new-provider"}`}
      {...props}
    />
  ) : null;
}

function ArkProviderEditor({
  serverId,
  visible,
  connection,
  onClose,
  onSaved,
  frame,
  children,
  presentation,
}: ArkProviderSheetProps & { frame?: ProviderSheetFrame }) {
  const { t } = useTranslation();
  const hosts = useHosts();
  const host = hosts.find((entry) => entry.serverId === serverId)?.label ?? serverId;
  const form = useArkProviderForm({ serverId, visible, connection, onSaved });
  const { values, change, fieldErrors, busy, diagnostic, error, run, close, supported } = form;

  const handleClose = useCallback(() => {
    close();
    onClose();
  }, [close, onClose]);

  const header = useMemo(
    () => ({
      title: t(connection ? "arkConnections.editProvider" : "arkConnections.addProvider"),
      back: frame?.returns
        ? { onPress: handleClose, accessibilityLabel: t("common.back") }
        : undefined,
    }),
    [connection, frame?.returns, handleClose, t],
  );

  const typeOptions = useMemo(
    () =>
      ARK_PROVIDER_TYPES.map((value) => ({
        id: value,
        value,
        label: t(`arkConnections.providerTypes.${value}`),
      })),
    [t],
  );
  const typeDisplay = useMemo(
    () => ({ label: t(`arkConnections.providerTypes.${values.providerType}`) }),
    [t, values.providerType],
  );
  const changeProviderType = useCallback(
    (value: ArkProviderType) => change("providerType", value),
    [change],
  );
  const options = useMemo(
    () => ARK_WIRE_APIS.map((value) => ({ id: value, value, label: value })),
    [],
  );
  const display = useMemo(() => ({ label: values.wire_api }), [values.wire_api]);
  const changeWireApi = useCallback((value: WireApi) => change("wire_api", value), [change]);

  const textChanges = useMemo(
    () => ({
      api_key: (value: string) => change("api_key", value),
      base_url: (value: string) => change("base_url", value),
      providerName: (value: string) => change("providerName", value),
      overloadAutoContinueSeconds: (value: string) => change("overloadAutoContinueSeconds", value),
    }),
    [change],
  );

  const check = useCallback(() => {
    void run("check");
  }, [run]);
  const save = useCallback(() => {
    void run("save");
  }, [run]);

  if (!supported) return <ModelManagementUpgrade />;
  return (
    <ArkEditorFrame
      presentation={presentation}
      sectionTitle="提供方技术信息"
      header={header}
      visible={visible}
      onClose={handleClose}
      showCloseButton={!frame?.returns}
      desktopMaxWidth={720}
      desktopHeight={frame?.desktopHeight}
      snapPoints={frame?.snapPoints ?? ["65%", "92%"]}
      testID="ark-provider-sheet"
    >
      <View style={styles.form}>
        <Text style={styles.label}>{t("arkConnections.host", { host })}</Text>
        <Text style={styles.hint}>{t("arkConnections.hostHint")}</Text>
        {connection ? (
          <Field label={t("arkConnections.fields.providerId")}>
            <Text style={styles.mono}>{connection.id}</Text>
          </Field>
        ) : null}
        <Field label={t("arkConnections.fields.providerName")} error={fieldErrors.providerName}>
          <FormTextInput
            value={values.providerName}
            onChangeText={textChanges.providerName}
            editable={busy !== "save"}
            invalid={Boolean(fieldErrors.providerName)}
            accessibilityLabel={t("arkConnections.fields.providerName")}
            testID="ark-providerName"
          />
        </Field>
        <Field label={t("arkConnections.fields.providerType")}>
          <SelectField
            value={values.providerType}
            selectedDisplay={typeDisplay}
            options={typeOptions}
            disabled={busy === "save"}
            onChange={changeProviderType}
            title={t("arkConnections.fields.providerType")}
            label={t("arkConnections.fields.providerType")}
            placeholder={t("arkConnections.fields.providerType")}
            emptyText={t("common.empty.noResults")}
            field={false}
            testID="ark-providerType"
          />
        </Field>
        {(["api_key", "base_url"] as const).map((field) => (
          <Field
            key={field}
            label={t(`arkConnections.fields.${field}`)}
            error={fieldErrors[field]}
            hint={
              field === "api_key"
                ? t("arkConnections.credentialHint")
                : t("arkConnections.baseUrlHint")
            }
          >
            <FormTextInput
              value={values[field]}
              onChangeText={textChanges[field]}
              editable={busy !== "save"}
              placeholder={PLACEHOLDERS[field]}
              autoCapitalize="none"
              autoCorrect={false}
              monospace
              invalid={Boolean(fieldErrors[field])}
              accessibilityLabel={t(`arkConnections.fields.${field}`)}
              testID={`ark-${field}`}
            />
          </Field>
        ))}
        <Field label={t("arkConnections.fields.wire_api")} error={fieldErrors.wire_api}>
          <SelectField
            value={values.wire_api}
            selectedDisplay={display}
            options={options}
            disabled={busy === "save"}
            onChange={changeWireApi}
            title={t("arkConnections.fields.wire_api")}
            label={t("arkConnections.fields.wire_api")}
            placeholder={t("arkConnections.fields.wire_api")}
            emptyText={t("common.empty.noResults")}
            field={false}
            testID="ark-wire_api"
          />
        </Field>
        <Field
          label={t("arkConnections.fields.overloadAutoContinueSeconds")}
          error={fieldErrors.overloadAutoContinueSeconds}
          hint={t("arkConnections.overloadAutoContinueHint")}
        >
          <FormTextInput
            value={values.overloadAutoContinueSeconds}
            onChangeText={textChanges.overloadAutoContinueSeconds}
            editable={busy !== "save"}
            placeholder={t("arkConnections.overloadAutoContinuePlaceholder")}
            autoCapitalize="none"
            autoCorrect={false}
            monospace
            invalid={Boolean(fieldErrors.overloadAutoContinueSeconds)}
            accessibilityLabel={t("arkConnections.fields.overloadAutoContinueSeconds")}
            testID="ark-overloadAutoContinueSeconds"
          />
        </Field>
        <Text style={styles.hint}>{t("arkConnections.checkHint")}</Text>
        <View style={styles.actions}>
          <Button
            variant="outline"
            onPress={check}
            disabled={busy !== null}
            loading={busy === "check"}
            testID="ark-check"
          >
            {t(busy === "check" ? "arkConnections.checking" : "arkConnections.check")}
          </Button>
          <Button
            onPress={save}
            disabled={busy !== null}
            loading={busy === "save"}
            testID="ark-save"
          >
            {t(busy === "save" ? "arkConnections.saving" : "common.actions.save")}
          </Button>
        </View>
        {error ? (
          <Text accessibilityRole="alert" style={styles.error} testID="ark-error">
            {error}
          </Text>
        ) : null}
        {diagnostic ? <ArkDiagnostic diagnostic={diagnostic} /> : null}
        {children}
      </View>
    </ArkEditorFrame>
  );
}

const PLACEHOLDERS = { api_key: "ARK_API_KEY", base_url: undefined };

const styles = StyleSheet.create((theme) => ({
  form: { padding: theme.spacing[4], gap: theme.spacing[3] },
  label: { color: theme.colors.foreground, fontSize: theme.fontSize.base },
  hint: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  mono: { fontFamily: theme.fontFamily.mono, color: theme.colors.foregroundMuted },
  error: { color: theme.colors.statusDanger, fontSize: theme.fontSize.sm },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2] },
  checkbox: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[2],
  },
  checkboxLabel: { flex: 1, color: theme.colors.foreground, fontSize: theme.fontSize.base },
}));
