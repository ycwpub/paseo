import { useCallback, useMemo } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import type { ArkAgent } from "@getpaseo/protocol/ark-models";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { CheckboxRow } from "@/components/ui/checkbox";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { settingsStyles } from "@/styles/settings";
import { useManagementForm } from "./use-management-form";
import { arkOperationErrorKey } from "./ark-connection-form";

export function managementErrorKey(error: unknown, fallback = "modelManagement.errors.failed") {
  const key = arkOperationErrorKey(error);
  return key === "arkConnections.errors.failed" ? fallback : key;
}

export function ManagementNameSheet({
  label,
  onClose,
  onSave,
}: {
  label: string;
  onClose: () => void;
  onSave: (name: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const header = useMemo(() => ({ title: t("modelManagement.rename") }), [t]);
  const { form, state } = useManagementForm({ name: label }, (values) =>
    values.name.trim() ? {} : { name: t("modelManagement.required") },
  );
  const change = useCallback((name: string) => form.change("name", name), [form]);
  const save = useCallback(
    () =>
      void form.submit(
        async ({ name }) => {
          await onSave(name.trim());
        },
        (error) => t(managementErrorKey(error)),
        onClose,
      ),
    [form, onClose, onSave, t],
  );
  const close = useCallback(() => {
    form.close();
    onClose();
  }, [form, onClose]);
  return (
    <AdaptiveModalSheet
      visible
      onClose={close}
      header={header}
      desktopMaxWidth={480}
      testID="management-name-sheet"
    >
      <View style={[settingsStyles.section, styles.form]}>
        <Field label={t("modelManagement.name")} error={state.errors.name}>
          <FormTextInput
            value={state.values.name}
            onChangeText={change}
            editable={!state.busy}
            invalid={Boolean(state.errors.name)}
            accessibilityLabel={t("modelManagement.name")}
            testID="management-name"
          />
        </Field>
        {state.error ? <Text accessibilityRole="alert">{state.error}</Text> : null}
        <Button
          onPress={save}
          disabled={state.busy}
          loading={state.busy}
          testID="management-name-save"
        >
          {t("common.actions.save")}
        </Button>
        <Button variant="outline" onPress={close}>
          {t("common.actions.cancel")}
        </Button>
      </View>
    </AdaptiveModalSheet>
  );
}
export interface ManagementDeleteTarget {
  label: string;
  models: { id: string; label: string; endpoint?: string }[];
  agents: ArkAgent[];
  nativeSupported: boolean;
  reason?: string;
}
export function ManagementDeleteSheet({
  target,
  onClose,
  onDelete,
  onDeleted,
}: {
  target: ManagementDeleteTarget;
  onClose: () => void;
  onDelete: (selection: { sync: boolean; agent?: ArkAgent }) => Promise<void>;
  onDeleted?: () => void;
}) {
  const { t } = useTranslation();
  const header = useMemo(() => ({ title: t("modelManagement.delete") }), [t]);
  const { form, state } = useManagementForm({ sync: false, agent: target.agents[0] }, (values) =>
    values.sync && !values.agent ? { agent: t("modelManagement.selectAgent") } : {},
  );
  const toggle = useCallback(
    () => form.change("sync", !state.values.sync),
    [form, state.values.sync],
  );
  const close = useCallback(() => {
    form.close();
    onClose();
  }, [form, onClose]);
  const deleted = useCallback(() => {
    onDeleted?.();
    onClose();
  }, [onDeleted, onClose]);
  const remove = useCallback(
    () =>
      void form.submit(
        async (selection) => {
          await onDelete(selection);
        },
        (error) => t(managementErrorKey(error)),
        deleted,
      ),
    [form, deleted, onDelete, t],
  );
  return (
    <AdaptiveModalSheet
      visible
      onClose={close}
      header={header}
      desktopMaxWidth={540}
      testID="management-delete-sheet"
    >
      <View style={[settingsStyles.section, styles.form]}>
        <View testID="management-delete-summary">
          <Text>{target.label}</Text>
          <Text>{t("modelManagement.affectedModels")}</Text>
          {target.models.map((model) => (
            <Text key={model.id}>
              {model.label} · {model.id}
              {model.endpoint ? ` · ${model.endpoint}` : ""}
            </Text>
          ))}
          {!target.models.length ? <Text>{t("modelManagement.empty")}</Text> : null}
          <Text>
            {t("modelManagement.affectedAgents", {
              agents: target.agents.join(", ") || t("modelManagement.none"),
            })}
          </Text>
        </View>
        <Text>{t("modelManagement.paseoOnly")}</Text>
        <CheckboxRow
          checked={state.values.sync}
          onToggle={toggle}
          disabled={state.busy || !target.nativeSupported || !target.agents.length}
          accessibilityLabel={t("modelManagement.deleteAgent")}
          testID="management-delete-agent"
        >
          <Text>{t("modelManagement.deleteAgent")}</Text>
        </CheckboxRow>
        {!target.nativeSupported ? (
          <Text>{target.reason ?? t("modelManagement.nativeUnsupported")}</Text>
        ) : null}
        {state.values.sync ? (
          <View>
            <Text>{t("modelManagement.oneAgent")}</Text>
            <Text testID="management-delete-scope">
              {t("modelManagement.selectedScope", { agent: state.values.agent })}
            </Text>
            {target.agents.map((agent) => (
              <AgentChoice
                key={agent}
                agent={agent}
                selected={state.values.agent === agent}
                disabled={state.busy}
                onSelect={form.change}
              />
            ))}
          </View>
        ) : null}
        {state.errors.agent || state.error ? (
          <Text accessibilityRole="alert">{state.errors.agent ?? state.error}</Text>
        ) : null}
        <Button
          variant="destructive"
          onPress={remove}
          disabled={state.busy}
          loading={state.busy}
          testID="management-delete-confirm"
        >
          {t("modelManagement.delete")}
        </Button>
        <Button variant="outline" onPress={close} testID="management-delete-cancel">
          {t("common.actions.cancel")}
        </Button>
      </View>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  form: { gap: theme.spacing[3] },
}));
function AgentChoice({
  agent,
  selected,
  disabled,
  onSelect,
}: {
  agent: ArkAgent;
  selected: boolean;
  disabled: boolean;
  onSelect: (key: "agent", agent: ArkAgent) => void;
}) {
  const choose = useCallback(() => onSelect("agent", agent), [agent, onSelect]);
  return (
    <CheckboxRow
      checked={selected}
      onToggle={choose}
      disabled={disabled}
      accessibilityLabel={agent}
      testID={`management-delete-select-${agent}`}
    >
      <Text>{agent}</Text>
    </CheckboxRow>
  );
}
