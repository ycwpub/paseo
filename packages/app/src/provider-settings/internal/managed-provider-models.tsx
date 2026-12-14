import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import type { ProviderProfileModel } from "@getpaseo/protocol/provider-config";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { SettingsCard, SettingsSection } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { CheckboxRow } from "@/components/ui/checkbox";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SearchField } from "@/components/ui/search-field";
import { useToast } from "@/contexts/toast-api-context";
import { useManagementForm } from "./use-management-form";
import { managementErrorKey } from "./management-sheets";
import { ModelManagementUpgrade } from "./model-management-capability";
import { useModelManagement } from "./model-management-state";
import { ManagedModelRow } from "./managed-model-actions";
import { managementStyles } from "./management-styles";
import type { ProviderEntry } from "./provider-config";
import { buildModelReaddPatch } from "./provider-model-management";
import { ProviderRefreshButton, type ProviderRefresh } from "./provider-refresh";
import { useShownModelsEditor } from "./use-shown-models";
import { useManagedDiscoveredModels } from "./use-managed-discovered-models";

export function ManagedProviderModels({
  serverId,
  entry,
  refresh,
}: {
  serverId: string;
  entry: ProviderEntry;
  refresh: ProviderRefresh | null;
}) {
  const { t } = useTranslation();
  const { config, patch, supported } = useModelManagement(serverId);
  const toast = useToast();
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const open = useCallback(() => setAdding(true), []);
  const close = useCallback(() => setAdding(false), []);
  const current = config?.providers[entry.provider];
  const shown = useShownModelsEditor({
    provider: entry.provider,
    config: config,
    patchConfig: patch,
  });
  const discovered = useManagedDiscoveredModels(
    serverId,
    entry.provider,
    entry.models,
    refresh?.busy ?? false,
  );
  const models = useMemo(() => {
    const result = new Map<string, ProviderProfileModel>();
    for (const model of [...discovered, ...(current?.additionalModels ?? [])]) {
      if (!result.has(model.id))
        result.set(model.id, { ...model, label: current?.modelLabels?.[model.id] ?? model.label });
    }
    return result;
  }, [current, discovered]);
  const excluded = new Set(current?.excludedModels ?? []);
  const excludedModels = useMemo(
    () =>
      [...(current?.excludedModels ?? [])].map(
        (id) => models.get(id) ?? { id, label: current?.modelLabels?.[id] ?? id },
      ),
    [current, models],
  );
  const add = useCallback(
    async (model: ProviderProfileModel) => {
      await patch(buildModelReaddPatch(entry.provider, model, current, supported));
    },
    [current, entry.provider, patch, supported],
  );
  if (!supported) return <ModelManagementUpgrade />;
  const q = query.trim().toLowerCase();
  const visible = [...models.values()].filter(
    (model) =>
      !excluded.has(model.id) && (!q || `${model.id} ${model.label}`.toLowerCase().includes(q)),
  );
  return (
    <SettingsSection title={t("modelManagement.models")} testID="provider-models">
      <View style={managementStyles.actions}>
        <SearchField
          value={query}
          onChangeText={setQuery}
          placeholder={t("settings.providers.models.searchPlaceholder")}
          clearAccessibilityLabel={t("sessions.actions.clearSearch")}
        />
        {refresh ? <ProviderRefreshButton refresh={refresh} form="labelled" /> : null}
        <Button variant="outline" onPress={open} testID="management-add-model">
          {t("modelManagement.addModel")}
        </Button>
        {refresh ? (
          <Button variant="ghost" onPress={shown.reset}>
            {t("settings.providers.models.resetShown")}
          </Button>
        ) : null}
      </View>
      <SettingsCard>
        {visible.map((model) => (
          <View key={model.id}>
            {refresh ? (
              <ShownModelChoice
                id={model.id}
                label={model.label}
                checked={shown.shownModels.includes(model.id)}
                toggle={shown.toggle}
              />
            ) : null}
            <ManagedModelRow
              serverId={serverId}
              provider={entry.provider}
              id={model.id}
              label={model.label}
              source={entry.source}
            />
          </View>
        ))}
        {!visible.length ? <Text>{t("modelManagement.empty")}</Text> : null}
      </SettingsCard>
      {excluded.size ? (
        <SettingsSection title={t("modelManagement.excluded")}>
          {excludedModels.map((model) => (
            <ReaddModel key={model.id} model={model} add={add} onError={toast.error} />
          ))}
        </SettingsSection>
      ) : null}
      {adding ? <AddManagedModelSheet onClose={close} add={add} /> : null}
    </SettingsSection>
  );
}
function ShownModelChoice({
  id,
  label,
  checked,
  toggle,
}: {
  id: string;
  label: string;
  checked: boolean;
  toggle: (id: string) => void;
}) {
  const change = useCallback(() => toggle(id), [id, toggle]);
  return (
    <CheckboxRow
      checked={checked}
      onToggle={change}
      accessibilityLabel={label}
      testID={`provider-model-shown-${id}`}
    >
      <Text>{label}</Text>
    </CheckboxRow>
  );
}
function ReaddModel({
  model,
  add,
  onError,
}: {
  model: ProviderProfileModel;
  add: (model: ProviderProfileModel) => Promise<void>;
  onError: (error: string) => void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const readd = useCallback(() => {
    setBusy(true);
    void add(model)
      .catch((error: unknown) =>
        onError(t(managementErrorKey(error, "modelManagement.errors.readdFailed"))),
      )
      .finally(() => setBusy(false));
  }, [add, model, onError, t]);
  return (
    <View style={managementStyles.modelRow}>
      <Text>
        {model.label} · {model.id}
      </Text>
      <Button variant="outline" onPress={readd} disabled={busy} testID={`readd-model-${model.id}`}>
        {t("modelManagement.readd")}
      </Button>
    </View>
  );
}
function AddManagedModelSheet({
  onClose,
  add,
}: {
  onClose: () => void;
  add: (model: ProviderProfileModel) => Promise<void>;
}) {
  const { t } = useTranslation();
  const header = useMemo(() => ({ title: t("modelManagement.addModel") }), [t]);
  const { form, state } = useManagementForm({ id: "", label: "" }, (values) =>
    values.id.trim() && !/\s/.test(values.id.trim()) ? {} : { id: t("modelManagement.required") },
  );
  const id = useCallback((value: string) => form.change("id", value), [form]);
  const label = useCallback((value: string) => form.change("label", value), [form]);
  const save = useCallback(
    () =>
      void form.submit(
        async (values) => {
          await add({ id: values.id.trim(), label: values.label.trim() || values.id.trim() });
        },
        (error) => t(managementErrorKey(error, "modelManagement.errors.addFailed")),
        onClose,
      ),
    [add, form, onClose, t],
  );
  const close = useCallback(() => {
    form.close();
    onClose();
  }, [form, onClose]);
  return (
    <AdaptiveModalSheet visible onClose={close} header={header} desktopMaxWidth={480}>
      <View style={managementStyles.body}>
        <Field label={t("modelManagement.addId")} error={state.errors.id}>
          <FormTextInput
            value={state.values.id}
            onChangeText={id}
            editable={!state.busy}
            accessibilityLabel={t("modelManagement.addId")}
            testID="management-model-id"
          />
        </Field>
        <Field label={t("modelManagement.name")}>
          <FormTextInput
            value={state.values.label}
            onChangeText={label}
            editable={!state.busy}
            accessibilityLabel={t("modelManagement.name")}
            testID="management-model-label"
          />
        </Field>
        {state.error ? <Text accessibilityRole="alert">{state.error}</Text> : null}
        <Button
          onPress={save}
          disabled={state.busy}
          loading={state.busy}
          testID="management-model-add"
        >
          {t("modelManagement.addModel")}
        </Button>
      </View>
    </AdaptiveModalSheet>
  );
}
