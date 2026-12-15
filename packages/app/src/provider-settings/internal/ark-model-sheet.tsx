import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { ARK_AGENTS, type ArkConnection } from "@getpaseo/protocol/ark-models";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { CheckboxRow } from "@/components/ui/checkbox";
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
}

export function ArkModelSheet(props: ArkModelSheetProps) {
  return props.visible ? (
    <ArkModelEditor
      key={`${props.serverId}:${props.connection.id}:${props.modelId ?? "new-model"}`}
      {...props}
    />
  ) : null;
}

function ArkModelEditor({
  serverId,
  visible,
  connection,
  modelId,
  onClose,
  onSaved,
  frame,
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
    }),
    [change],
  );

  const agentToggles = useMemo(
    () =>
      Object.fromEntries(
        ARK_AGENTS.map((agent) => [
          agent,
          () =>
            change(
              "agents",
              values.agents.includes(agent)
                ? values.agents.filter((item) => item !== agent)
                : [...values.agents, agent],
            ),
        ]),
      ),
    [change, values.agents],
  );

  const test = useCallback(() => {
    void run("test");
  }, [run]);
  const save = useCallback(() => {
    void run("save");
  }, [run]);

  if (!supported) return <ModelManagementUpgrade />;
  return (
    <AdaptiveModalSheet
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
        <Field label={t("arkConnections.fields.agents")} error={fieldErrors.agents}>
          <View style={styles.agents}>
            {ARK_AGENTS.map((agent) => (
              <CheckboxRow
                key={agent}
                checked={values.agents.includes(agent)}
                accessibilityLabel={agent}
                testID={`ark-agent-${agent}`}
                disabled={busy === "save"}
                style={styles.checkbox}
                onToggle={agentToggles[agent]}
              >
                <Text style={styles.label}>{agent}</Text>
              </CheckboxRow>
            ))}
          </View>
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
      </View>
    </AdaptiveModalSheet>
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
