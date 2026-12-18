/* eslint-disable react-perf/jsx-no-new-function-as-prop */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type {
  ModelSourceConfig,
  ModelSourceFormat,
  ModelSourceMapping,
  ModelSourceStatus,
  ModelSourceSyncReport,
} from "@getpaseo/protocol/model-sources";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SelectField } from "@/components/ui/select-field";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient } from "@/runtime/host-runtime";

interface DraftSource {
  id: string;
  url: string;
  format: ModelSourceFormat;
  refreshIntervalMinutes: string;
  labelPrefix: string;
  headersText: string;
  mappingText: string;
}

const FORMAT_OPTIONS: Array<{ id: ModelSourceFormat; value: ModelSourceFormat; label: string }> = [
  { id: "ferry", value: "ferry", label: "Ferry" },
  { id: "openai", value: "openai", label: "OpenAI" },
  { id: "custom", value: "custom", label: "Custom" },
];

function emptyDraft(): DraftSource {
  return {
    id: "",
    url: "",
    format: "ferry",
    refreshIntervalMinutes: "1440",
    labelPrefix: "",
    headersText: "",
    mappingText: "",
  };
}

function draftFromSource(source: ModelSourceConfig): DraftSource {
  return {
    id: source.id,
    url: source.url,
    format: source.format,
    refreshIntervalMinutes: String(source.refreshIntervalMinutes ?? 1440),
    labelPrefix: source.labelPrefix ?? "",
    headersText: source.headers ? JSON.stringify(source.headers) : "",
    mappingText: source.mapping ? JSON.stringify(source.mapping) : "",
  };
}

// eslint-disable-next-line complexity
function parseDraft(draft: DraftSource, existing: ModelSourceConfig[]): ModelSourceConfig {
  const id = draft.id.trim();
  if (!id) throw new Error("errorId");
  if (existing.some((source) => source.id === id)) throw new Error("errorDuplicateId");
  let url: URL;
  try {
    url = new URL(draft.url.trim());
  } catch {
    throw new Error("errorUrl");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("errorUrl");
  const intervalText = draft.refreshIntervalMinutes.trim();
  const refreshIntervalMinutes = intervalText === "" ? undefined : Number(intervalText);
  if (
    refreshIntervalMinutes !== undefined &&
    (!Number.isInteger(refreshIntervalMinutes) || refreshIntervalMinutes < 5)
  ) {
    throw new Error("errorInterval");
  }
  let headers: Record<string, string> | undefined;
  if (draft.headersText.trim()) {
    try {
      const parsed = JSON.parse(draft.headersText) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("headers");
      }
      headers = Object.fromEntries(
        Object.entries(parsed as Record<string, unknown>).map(([key, value]) => [
          key,
          String(value),
        ]),
      );
    } catch {
      throw new Error("errorHeaders");
    }
  }
  let mapping: ModelSourceMapping | undefined;
  if (draft.format === "custom" && draft.mappingText.trim()) {
    try {
      const parsed = JSON.parse(draft.mappingText) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        throw new Error("mapping");
      mapping = parsed as ModelSourceMapping;
    } catch {
      throw new Error("errorMapping");
    }
  }
  return {
    id,
    url: draft.url.trim(),
    format: draft.format,
    ...(refreshIntervalMinutes !== undefined ? { refreshIntervalMinutes } : {}),
    ...(draft.labelPrefix ? { labelPrefix: draft.labelPrefix } : {}),
    ...(headers ? { headers } : {}),
    ...(mapping ? { mapping } : {}),
  };
}

function statusHint(
  status: ModelSourceStatus | undefined,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  if (!status) return t("modelSources.status.never");
  if (status.error) return t("modelSources.status.error", { error: status.error });
  if (!status.ok) return t("modelSources.status.never");
  const parts = [
    t("modelSources.status.modelCount").replace("{{count}}", String(status.modelCount)),
    status.fetchedAt ? new Date(status.fetchedAt).toLocaleString() : "",
    status.stale ? t("modelSources.status.stale") : "",
  ];
  return parts.filter(Boolean).join(" · ");
}

export function ModelSourcesSection({
  serverId,
  provider,
}: {
  serverId: string;
  provider: string;
}) {
  const { t: rawT } = useTranslation();
  const t = rawT as unknown as (key: string, options?: Record<string, unknown>) => string;
  const supported = useHostFeature(serverId, "modelSources");
  const { config, patchConfig } = useDaemonConfig(serverId);
  const client = useHostRuntimeClient(serverId);
  const providerConfig = config?.providers?.[provider];
  const savedSources = useMemo(
    () => (providerConfig?.modelSources ?? []) as ModelSourceConfig[],
    [providerConfig],
  );
  const aliases = useMemo(() => providerConfig?.modelAliases ?? {}, [providerConfig]);
  const [sources, setSources] = useState<ModelSourceConfig[]>(savedSources);
  const [draft, setDraft] = useState<DraftSource | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [statuses, setStatuses] = useState<ModelSourceStatus[]>([]);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [reports, setReports] = useState<ModelSourceSyncReport[]>([]);
  const [rewriteMessage, setRewriteMessage] = useState<string | null>(null);

  useEffect(() => {
    setSources(savedSources);
  }, [savedSources]);

  const loadStatus = useCallback(async () => {
    if (!client) return;
    const result = await client.getModelSourcesStatus();
    if (result.error) throw new Error(result.error);
    setStatuses(result.sources.filter((status) => status.provider === provider));
  }, [client, provider]);

  useEffect(() => {
    void loadStatus().catch(() => undefined);
  }, [loadStatus, savedSources]);

  const saveSources = useCallback(
    async (next: ModelSourceConfig[]) => {
      const saved = await patchConfig({
        providers: { [provider]: { modelSources: next } },
      });
      const persisted = (saved?.providers?.[provider]?.modelSources ?? next) as ModelSourceConfig[];
      setSources(persisted);
    },
    [patchConfig, provider],
  );

  const submitDraft = useCallback(async () => {
    if (!draft) return;
    setFormError(null);
    try {
      const others = sources.filter((source) => source.id !== editingId);
      const parsed = parseDraft(draft, others);
      const next = editingId
        ? sources.map((source) => (source.id === editingId ? parsed : source))
        : [...sources, parsed];
      await saveSources(next);
      setDraft(null);
      setEditingId(null);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "errorSave");
    }
  }, [draft, editingId, saveSources, sources]);

  const removeSource = useCallback(
    async (sourceId: string) => {
      await saveSources(sources.filter((source) => source.id !== sourceId));
    },
    [saveSources, sources],
  );

  const syncNow = useCallback(async () => {
    if (!client) return;
    setSyncing(true);
    setSyncError(null);
    setRewriteMessage(null);
    try {
      const result = await client.syncModelSources({ provider });
      if (result.error) throw new Error(result.error);
      setStatuses(result.sources.filter((status) => status.provider === provider));
      setReports(result.reports);
    } catch (error) {
      setSyncError(error instanceof Error ? error.message : String(error));
    } finally {
      setSyncing(false);
    }
  }, [client, provider]);

  const rewriteAgents = useCallback(
    async (aliasMap: Record<string, string>) => {
      if (!client || Object.keys(aliasMap).length === 0) return;
      setSyncError(null);
      try {
        const result = await client.rewriteAgentsForModelAliases(provider, aliasMap);
        if (result.error) throw new Error(result.error);
        setRewriteMessage(
          t("modelSources.rewriteResult", {
            rewritten: result.rewritten.length,
            skipped: result.skippedArchived,
          }),
        );
      } catch (error) {
        setSyncError(error instanceof Error ? error.message : String(error));
      }
    },
    [client, provider, t],
  );

  const applySuggestion = useCallback(
    async (from: string, to: string) => {
      const nextAliases = { ...aliases, [from]: to };
      await patchConfig({ providers: { [provider]: { modelAliases: nextAliases } } });
      await rewriteAgents({ [from]: to });
    },
    [aliases, patchConfig, provider, rewriteAgents],
  );

  const currentDraft = draft;
  const selectedFormat =
    FORMAT_OPTIONS.find((option) => option.value === currentDraft?.format) ?? null;
  const suggestions = reports.flatMap((report) =>
    report.aliasSuggestions.map((suggestion) => ({ ...suggestion, sourceId: report.sourceId })),
  );

  if (!supported) return null;

  const formErrorText = formError
    ? t(`modelSources.errors.${formError}`, { defaultValue: t("modelSources.errors.errorSave") })
    : null;

  return (
    <SettingsSection title={t("modelSources.title")} testID="model-sources-section">
      <SettingsCard>
        {sources.length === 0 ? (
          <SettingsRow label={t("modelSources.empty")} hint={t("modelSources.emptyHint")} />
        ) : (
          sources.map((source) => {
            const status = statuses.find((candidate) => candidate.sourceId === source.id);
            return (
              <SettingsRow
                key={source.id}
                label={source.id}
                hint={`${source.url} · ${source.format} · ${source.refreshIntervalMinutes ?? 1440}m · ${statusHint(status, t)}`}
                testID={`model-source-${source.id}`}
              >
                <View style={styles.actions}>
                  <Button
                    size="sm"
                    variant="outline"
                    onPress={() => {
                      setEditingId(source.id);
                      setDraft(draftFromSource(source));
                      setFormError(null);
                    }}
                    testID={`model-source-edit-${source.id}`}
                  >
                    {t("modelSources.edit")}
                  </Button>
                  <Button
                    size="sm"
                    variant="destructive"
                    onPress={() => void removeSource(source.id)}
                    testID={`model-source-remove-${source.id}`}
                  >
                    {t("modelSources.remove")}
                  </Button>
                </View>
              </SettingsRow>
            );
          })
        )}
      </SettingsCard>

      {draft ? (
        <View style={styles.form}>
          <SettingsCard>
            <View style={styles.formBody}>
              <Field label={t("modelSources.fields.id")}>
                <FormTextInput
                  value={draft.id}
                  onChangeText={(id) => setDraft({ ...draft, id })}
                  placeholder="ferry"
                  testID="model-source-id"
                />
              </Field>
              <Field label={t("modelSources.fields.url")}>
                <FormTextInput
                  value={draft.url}
                  onChangeText={(url) => setDraft({ ...draft, url })}
                  placeholder="http://127.0.0.1:8790/_ferry/models"
                  testID="model-source-url"
                />
              </Field>
              <Field label={t("modelSources.fields.format")}>
                <SelectField
                  value={draft.format}
                  options={FORMAT_OPTIONS}
                  selectedDisplay={selectedFormat}
                  onChange={(format) => setDraft({ ...draft, format })}
                  disabled={false}
                  title={t("modelSources.fields.format")}
                  label={t("modelSources.fields.format")}
                  placeholder="Ferry"
                  emptyText={t("modelManagement.none")}
                  field={false}
                  testID="model-source-format"
                />
              </Field>
              <Field label={t("modelSources.fields.interval")}>
                <FormTextInput
                  value={draft.refreshIntervalMinutes}
                  onChangeText={(refreshIntervalMinutes) =>
                    setDraft({ ...draft, refreshIntervalMinutes })
                  }
                  placeholder="1440"
                  testID="model-source-interval"
                />
              </Field>
              <Field label={t("modelSources.fields.labelPrefix")}>
                <FormTextInput
                  value={draft.labelPrefix}
                  onChangeText={(labelPrefix) => setDraft({ ...draft, labelPrefix })}
                  placeholder="Ferry "
                  testID="model-source-label-prefix"
                />
              </Field>
              <Field
                label={t("modelSources.fields.headers")}
                hint={t("modelSources.fields.headersHint")}
              >
                <FormTextInput
                  value={draft.headersText}
                  onChangeText={(headersText) => setDraft({ ...draft, headersText })}
                  placeholder='{"x-ferry-token":"${FERRY_TOKEN}"}'
                  testID="model-source-headers"
                />
              </Field>
              {draft.format === "custom" ? (
                <Field label={t("modelSources.fields.mapping")}>
                  <FormTextInput
                    value={draft.mappingText}
                    onChangeText={(mappingText) => setDraft({ ...draft, mappingText })}
                    placeholder='{"items":"data.models","id":"id","label":"name"}'
                    testID="model-source-mapping"
                  />
                </Field>
              ) : null}
              {formErrorText ? (
                <Text
                  accessibilityRole="alert"
                  style={styles.error}
                  testID="model-source-form-error"
                >
                  {formErrorText}
                </Text>
              ) : null}
              <View style={styles.actions}>
                <Button
                  variant="default"
                  size="sm"
                  onPress={() => void submitDraft()}
                  testID="model-source-save"
                >
                  {t("modelSources.save")}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onPress={() => {
                    setDraft(null);
                    setEditingId(null);
                    setFormError(null);
                  }}
                  testID="model-source-cancel"
                >
                  {t("modelSources.cancel")}
                </Button>
              </View>
            </View>
          </SettingsCard>
        </View>
      ) : null}

      <View style={styles.actions}>
        {!draft ? (
          <Button
            variant="outline"
            size="sm"
            onPress={() => {
              setEditingId(null);
              setDraft(emptyDraft());
              setFormError(null);
            }}
            testID="model-source-add"
          >
            {t("modelSources.add")}
          </Button>
        ) : null}
        <Button
          variant="default"
          size="sm"
          loading={syncing}
          disabled={!client || syncing}
          onPress={() => void syncNow()}
          testID="model-source-sync"
        >
          {t("modelSources.syncNow")}
        </Button>
        {Object.keys(aliases).length > 0 ? (
          <Button
            variant="outline"
            size="sm"
            onPress={() => void rewriteAgents(aliases)}
            testID="model-source-rewrite-agents"
          >
            {t("modelSources.rewriteAgents")}
          </Button>
        ) : null}
      </View>

      {syncError ? (
        <Text accessibilityRole="alert" style={styles.error} testID="model-source-error">
          {syncError}
        </Text>
      ) : null}
      {rewriteMessage ? (
        <Text style={styles.hint} testID="model-source-rewrite-result">
          {rewriteMessage}
        </Text>
      ) : null}
      {suggestions.length > 0 ? (
        <SettingsCard>
          {suggestions.map((suggestion) => (
            <SettingsRow
              key={`${suggestion.sourceId}-${suggestion.from}-${suggestion.to}`}
              label={`${suggestion.from} → ${suggestion.to}`}
              hint={suggestion.reason}
            >
              <Button
                size="sm"
                variant="outline"
                onPress={() => void applySuggestion(suggestion.from, suggestion.to)}
                testID={`model-source-apply-alias-${suggestion.from}`}
              >
                {t("modelSources.applyAlias")}
              </Button>
            </SettingsRow>
          ))}
        </SettingsCard>
      ) : null}
      {reports.length > 0 ? (
        <Text style={styles.hint} testID="model-source-last-sync">
          {reports
            .map((report) =>
              t("modelSources.syncSummary", {
                source: report.sourceId,
                added: report.added.length,
                removed: report.removed.length,
                updated: report.updated.length,
              }),
            )
            .join("\n")}
        </Text>
      ) : null}
    </SettingsSection>
  );
}

const styles = StyleSheet.create((theme) => ({
  actions: { flexDirection: "row", gap: theme.spacing[2], flexWrap: "wrap" },
  form: { marginTop: theme.spacing[3] },
  formBody: { padding: theme.spacing[4], gap: theme.spacing[3] },
  error: { color: theme.colors.statusDanger, fontSize: theme.fontSize.sm },
  hint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    marginTop: theme.spacing[2],
  },
}));
