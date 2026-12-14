import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import {
  ARK_AGENTS,
  ARK_WIRE_APIS,
  type ArkConnection,
  type ArkConnectionDiagnostic,
  type ArkConnectionResult,
  type WireApi,
} from "@getpaseo/protocol/ark-models";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { CheckboxRow } from "@/components/ui/checkbox";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SelectField } from "@/components/ui/select-field";
import { useHosts } from "@/runtime/host-runtime";
import { arkWarningKey, useArkConnectionForm } from "./ark-connection-form";
import type { ArkEditorMode } from "./ark-multi-form";
import { ArkProviderTarget } from "./ark-provider-target";
import { ModelManagementUpgrade } from "./model-management-capability";
import { OVERLAY_SHEET_FRAME, type ProviderSheetFrame } from "./sheet-frame";

export interface ArkConnectionSheetProps {
  serverId: string;
  visible: boolean;
  connection?: ArkConnection;
  mode?: ArkEditorMode;
  modelId?: string;
  onClose: () => void;
  onSaved: (result: ArkConnectionResult, refreshFailed?: boolean) => void;
  frame?: ProviderSheetFrame;
}

export function ArkConnectionSheet(props: ArkConnectionSheetProps) {
  // Each opening owns its inputs and async lifetime, including externally dismissed sheets.
  return props.visible ? (
    <ArkConnectionEditor
      key={`${props.serverId}:${props.connection?.id ?? "new"}:${props.mode ?? "edit"}:${props.modelId ?? ""}`}
      {...props}
    />
  ) : null;
}

function ArkConnectionEditor({
  serverId,
  visible,
  connection,
  mode,
  modelId,
  onClose,
  onSaved,
  frame = OVERLAY_SHEET_FRAME,
}: ArkConnectionSheetProps) {
  const { t } = useTranslation();
  const hosts = useHosts();
  const host = hosts.find((entry) => entry.serverId === serverId)?.label ?? serverId;
  const form = useArkConnectionForm({ serverId, visible, connection, mode, modelId, onSaved });
  const { values, change, fieldErrors, busy, diagnostic, error, run, close } = form;
  const handleClose = useCallback(() => {
    close();
    onClose();
  }, [close, onClose]);
  const header = useMemo(
    () => ({
      title: t(connection ? "arkConnections.edit" : "arkConnections.add"),
      back: frame.returns
        ? { onPress: handleClose, accessibilityLabel: t("common.back") }
        : undefined,
    }),
    [connection, frame.returns, handleClose, t],
  );
  const options = useMemo(
    () => ARK_WIRE_APIS.map((value) => ({ id: value, value, label: value })),
    [],
  );
  const display = useMemo(() => ({ label: values.wire_api }), [values.wire_api]);
  const changeWireApi = useCallback((value: WireApi) => change("wire_api", value), [change]);
  const textChanges = useMemo(
    () => ({
      endpoint: (value: string) => change("endpoint", value),
      api_key: (value: string) => change("api_key", value),
      base_url: (value: string) => change("base_url", value),
      name: (value: string) => change("name", value),
      providerName: (value: string) => change("providerName", value),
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
  const toggleTerminal = useCallback(
    () => change("addTerminal", !values.addTerminal),
    [change, values.addTerminal],
  );
  const check = useCallback(() => {
    void run("check");
  }, [run]);
  const test = useCallback(() => {
    void run("test");
  }, [run]);
  const save = useCallback(() => {
    void run("save");
  }, [run]);

  if (!form.supported) return <ModelManagementUpgrade />;
  return (
    <AdaptiveModalSheet
      header={header}
      visible={visible}
      onClose={handleClose}
      showCloseButton={!frame.returns}
      desktopMaxWidth={frame.desktopMaxWidth}
      desktopHeight={frame.desktopHeight}
      snapPoints={frame.snapPoints}
      testID="ark-connection-sheet"
    >
      <View style={styles.form}>
        <Text style={styles.label}>{t("arkConnections.host", { host })}</Text>
        <Text style={styles.hint}>{t("arkConnections.hostHint")}</Text>
        <ArkProviderTarget
          serverId={serverId}
          target={form.providerTarget}
          locked={Boolean(connection)}
          select={form.selectProvider}
          disabled={busy !== null}
        />
        <Field label={t("modelManagement.providerName")} error={fieldErrors.providerName}>
          <FormTextInput
            value={values.providerName}
            onChangeText={textChanges.providerName}
            editable={
              busy !== "save" &&
              mode !== "add-model" &&
              (Boolean(connection) || form.providerTarget.id === "new")
            }
            invalid={Boolean(fieldErrors.providerName)}
            accessibilityLabel={t("modelManagement.providerName")}
            testID="ark-providerName"
          />
        </Field>
        {(["endpoint", "api_key", "base_url"] as const).map((field) => (
          <Field
            key={field}
            label={t(`arkConnections.fields.${field}`)}
            error={fieldErrors[field]}
            hint={field === "api_key" ? t("arkConnections.credentialHint") : undefined}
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
        <CheckboxRow
          checked={values.addTerminal}
          onToggle={toggleTerminal}
          disabled={busy === "save"}
          accessibilityLabel={t("arkConnections.terminal")}
          style={styles.checkbox}
          testID="ark-terminal"
        >
          <Text style={styles.checkboxLabel}>{t("arkConnections.terminal")}</Text>
        </CheckboxRow>
        {(["name", "contextWindow"] as const).map((field) => (
          <Field key={field} label={t(`arkConnections.fields.${field}`)} error={fieldErrors[field]}>
            <FormTextInput
              value={values[field]}
              onChangeText={textChanges[field]}
              editable={busy !== "save"}
              keyboardType={field === "contextWindow" ? "number-pad" : "default"}
              invalid={Boolean(fieldErrors[field])}
              accessibilityLabel={t(`arkConnections.fields.${field}`)}
              testID={`ark-${field}`}
            />
          </Field>
        ))}
        <Text style={styles.hint}>{t("arkConnections.checkHint")}</Text>
        <Text style={styles.hint}>{t("arkConnections.testHint")}</Text>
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

function ArkDiagnostic({ diagnostic }: { diagnostic: ArkConnectionDiagnostic }) {
  const { t } = useTranslation();
  const warnings = Array.from(
    new Set(["arkConnections.runtimeUnverified", ...diagnostic.warnings.map(arkWarningKey)]),
  );
  return (
    <View style={styles.diagnostic} accessibilityLiveRegion="polite" testID="ark-diagnostic">
      <Text style={styles.label}>
        {t(diagnostic.verified ? "arkConnections.modelPassed" : "arkConnections.modelUntested")}
      </Text>
      <Text style={styles.hint}>
        {t("arkConnections.credential", {
          name: diagnostic.credential.envVar,
          status: t(`arkConnections.credentials.${diagnostic.credential.status}`),
        })}
      </Text>
      {diagnostic.agents.map((agent) => (
        <Text key={agent.agent} style={styles.hint}>
          {t("arkConnections.agent", {
            agent: agent.agent,
            status: t(`arkConnections.agents.${agent.status}`),
          })}
        </Text>
      ))}
      {diagnostic.model?.model ? (
        <Text style={styles.hint}>
          {t("arkConnections.model", { model: diagnostic.model.model })}
        </Text>
      ) : null}
      {diagnostic.model?.contextWindow ? (
        <Text style={styles.hint}>
          {t("arkConnections.context", {
            tokens: diagnostic.model.contextWindow,
            source: t(`arkConnections.sources.${diagnostic.model.source ?? "unknown"}`),
          })}
        </Text>
      ) : null}
      {warnings.map((key) => (
        <Text key={key} style={styles.hint}>
          {t(key)}
        </Text>
      ))}
    </View>
  );
}

const PLACEHOLDERS = { endpoint: "ep-...", api_key: "ARK_API_KEY", base_url: undefined };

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
  checkboxLabel: { flex: 1, color: theme.colors.foreground, fontSize: theme.fontSize.base },
  diagnostic: {
    padding: theme.spacing[3],
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.md,
    gap: theme.spacing[2],
  },
}));
