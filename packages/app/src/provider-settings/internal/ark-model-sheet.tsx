import { useCallback, useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { type ArkConnection } from "@getpaseo/protocol/ark-models";
import { normalizeArkConnection } from "@getpaseo/protocol/ark-model-normalization";
import { ArkEditorFrame, type ArkEditorPresentation } from "./ark-editor-frame";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { useArkModelForm } from "./ark-connection-form";
import type { ArkConnectionResult } from "@getpaseo/protocol/ark-models";
import { ArkDiagnostic } from "./ark-diagnostic";
import { ModelManagementUpgrade } from "./model-management-capability";
import type { ProviderSheetFrame } from "./sheet-frame";

export interface ArkModelSheetProps {
  serverId: string;
  visible: boolean;
  connection: ArkConnection;
  modelId?: string;
  onClose: () => void;
  onSaved: (result: ArkConnectionResult, refreshFailed?: boolean) => void;
  frame?: ProviderSheetFrame;
  children?: ReactNode;
  presentation?: ArkEditorPresentation;
}

export function ArkModelSheet(props: ArkModelSheetProps) {
  return props.visible ? (
    <ArkModelEditor
      key={`${props.serverId}:${props.connection.id}:${props.modelId ?? "new-model"}`}
      {...props}
    />
  ) : null;
}

function ArkMetadataModel({
  connection,
  modelId,
  endpoint,
  diagnostic,
}: {
  connection: ArkConnection;
  modelId?: string;
  endpoint: string;
  diagnostic: import("@getpaseo/protocol/ark-models").ArkConnectionDiagnostic | null;
}) {
  const { t } = useTranslation();
  const model = modelId ? normalizeArkConnection(connection).models[modelId] : undefined;
  const modelName =
    diagnostic?.model?.model ?? (model?.endpoint === endpoint ? model?.metadata?.model : undefined);
  return (
    <Field label={t("arkConnections.fields.metadataModel")}>
      <Text selectable style={styles.hint} testID="ark-metadata-model">
        {modelName || t("arkConnections.metadataModelMissing")}
      </Text>
    </Field>
  );
}

function ArkModelEditor({
  serverId,
  visible,
  connection,
  modelId,
  onClose,
  onSaved,
  frame,
  children,
  presentation,
}: ArkModelSheetProps & { frame?: ProviderSheetFrame }) {
  const { t } = useTranslation();
  const form = useArkModelForm({ serverId, visible, connection, modelId, onSaved });
  const { values, change, fieldErrors, busy, diagnostic, error, run, close, supported } = form;

  const handleClose = useCallback(() => {
    close();
    onClose();
  }, [close, onClose]);

  const header = useMemo(
    () => ({
      title: t(modelId ? "arkConnections.editModel" : "arkConnections.addModel"),
      back: frame?.returns
        ? { onPress: handleClose, accessibilityLabel: t("common.back") }
        : undefined,
    }),
    [modelId, frame?.returns, handleClose, t],
  );

  const textChanges = useMemo(
    () => ({
      endpoint: (value: string) => change("endpoint", value),
      name: (value: string) => change("name", value),
      contextWindow: (value: string) => change("contextWindow", value),
      tokensPerMinute: (value: string) => change("tokensPerMinute", value.replace(/[^0-9]/g, "")),
      maxConcurrency: (value: string) => change("maxConcurrency", value.replace(/[^0-9]/g, "")),
      reasoningEfforts: (value: string) => change("reasoningEfforts", value),
    }),
    [change],
  );

  const test = useCallback(() => {
    void run("test");
  }, [run]);
  const save = useCallback(() => {
    void run("save");
  }, [run]);

  if (!supported) return <ModelManagementUpgrade />;
  return (
    <ArkEditorFrame
      presentation={presentation}
      sectionTitle="模型信息"
      header={header}
      visible={visible}
      onClose={handleClose}
      showCloseButton={!frame?.returns}
      desktopMaxWidth={720}
      desktopHeight={frame?.desktopHeight}
      snapPoints={frame?.snapPoints ?? ["65%", "92%"]}
      testID="ark-model-sheet"
    >
      <View style={styles.form}>
        <Text style={styles.label}>{connection.providerName ?? connection.id}</Text>
        <Field label={t("arkConnections.fields.endpoint")} error={fieldErrors.endpoint}>
          <FormTextInput
            value={values.endpoint}
            onChangeText={textChanges.endpoint}
            editable={busy !== "save"}
            placeholder="ep-..."
            autoCapitalize="none"
            autoCorrect={false}
            monospace
            invalid={Boolean(fieldErrors.endpoint)}
            accessibilityLabel={t("arkConnections.fields.endpoint")}
            testID="ark-endpoint"
          />
        </Field>
        <ArkMetadataModel
          connection={connection}
          modelId={modelId}
          endpoint={values.endpoint}
          diagnostic={diagnostic}
        />
        <Field label={t("arkConnections.fields.name")} error={fieldErrors.name}>
          <FormTextInput
            value={values.name}
            onChangeText={textChanges.name}
            editable={busy !== "save"}
            invalid={Boolean(fieldErrors.name)}
            accessibilityLabel={t("arkConnections.fields.name")}
            testID="ark-name"
          />
        </Field>
        <Field label={t("arkConnections.fields.contextWindow")} error={fieldErrors.contextWindow}>
          <FormTextInput
            value={values.contextWindow}
            onChangeText={textChanges.contextWindow}
            editable={busy !== "save"}
            keyboardType="number-pad"
            invalid={Boolean(fieldErrors.contextWindow)}
            accessibilityLabel={t("arkConnections.fields.contextWindow")}
            testID="ark-contextWindow"
          />
        </Field>
        <Field
          label={t("arkConnections.fields.tokensPerMinute")}
          error={fieldErrors.tokensPerMinute}
          hint={t("arkConnections.modelLimitHint")}
        >
          <FormTextInput
            value={values.tokensPerMinute}
            onChangeText={textChanges.tokensPerMinute}
            editable={busy !== "save"}
            keyboardType="number-pad"
            placeholder={t("arkConnections.modelLimitPlaceholder")}
            invalid={Boolean(fieldErrors.tokensPerMinute)}
            accessibilityLabel={t("arkConnections.fields.tokensPerMinute")}
            testID="ark-tokensPerMinute"
          />
        </Field>
        <Field label={t("arkConnections.fields.maxConcurrency")} error={fieldErrors.maxConcurrency}>
          <FormTextInput
            value={values.maxConcurrency}
            onChangeText={textChanges.maxConcurrency}
            editable={busy !== "save"}
            keyboardType="number-pad"
            placeholder={t("arkConnections.modelLimitPlaceholder")}
            invalid={Boolean(fieldErrors.maxConcurrency)}
            accessibilityLabel={t("arkConnections.fields.maxConcurrency")}
            testID="ark-maxConcurrency"
          />
        </Field>
        <Field
          label={t("arkConnections.fields.reasoningEfforts")}
          hint={t("arkConnections.reasoningEffortsHint")}
        >
          <FormTextInput
            value={values.reasoningEfforts}
            onChangeText={textChanges.reasoningEfforts}
            editable={busy !== "save"}
            placeholder="low, medium, high"
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel={t("arkConnections.fields.reasoningEfforts")}
            testID="ark-reasoningEfforts"
          />
        </Field>
        <Text style={styles.hint}>{t("arkConnections.testHint")}</Text>
        <View style={styles.actions}>
          <Button
            variant="outline"
            onPress={test}
            disabled={busy !== null}
            loading={busy === "test"}
            testID="ark-test"
          >
            {t(busy === "test" ? "arkConnections.testing" : "arkConnections.test")}
          </Button>
          <Button
            onPress={save}
            disabled={busy !== null}
            loading={busy === "save"}
            testID="ark-save"
          >
            {t(busy === "save" ? "arkConnections.saving" : "arkConnections.save")}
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

const styles = StyleSheet.create((theme) => ({
  form: { padding: theme.spacing[4], gap: theme.spacing[3] },
  label: { color: theme.colors.foreground, fontSize: theme.fontSize.base },
  hint: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  error: { color: theme.colors.statusDanger, fontSize: theme.fontSize.sm },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2] },
  agents: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[3] },
  checkbox: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[2],
  },
}));
