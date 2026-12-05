import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Copy, RefreshCw } from "lucide-react-native";
import * as Clipboard from "expo-clipboard";
import type { CliToolDescriptor } from "@getpaseo/protocol/tools/cli-tool-catalog";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { SearchField } from "@/components/ui/search-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { StatusBadge } from "@/components/ui/status-badge";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { settingsStyles } from "@/styles/settings";
import { filterCliTools, type ToolSourceFilter } from "./tool-catalog-model";
import { useToolCatalog } from "./use-tool-catalog";

function ToolCatalogRow({ tool }: { tool: CliToolDescriptor }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const [copying, setCopying] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const copyCommand = useCallback(async () => {
    setCopying(true);
    setCopied(false);
    setCopyFailed(false);
    try {
      if ((await Clipboard.setStringAsync(tool.command)) === false) {
        setCopyFailed(true);
        return;
      }
      setCopied(true);
    } catch {
      setCopyFailed(true);
    } finally {
      setCopying(false);
    }
  }, [tool.command]);

  return (
    <View style={settingsStyles.card} testID={`cli-tool-${tool.id}`}>
      <View style={styles.tool}>
        <View style={styles.row}>
          <View style={styles.name}>
            <Text style={settingsStyles.rowTitle}>{tool.name}</Text>
            <Text style={settingsStyles.rowHint}>{tool.description}</Text>
          </View>
          <StatusBadge label={t(`settings.host.tools.sources.${tool.source}`)} />
        </View>
        <View style={styles.row}>
          <View style={styles.detail}>
            <Text style={settingsStyles.rowHint}>{t("settings.host.tools.command")}</Text>
            <Text selectable style={styles.code}>
              {tool.command}
            </Text>
          </View>
          <Button
            size="sm"
            variant="ghost"
            leftIcon={Copy}
            loading={copying}
            onPress={copyCommand}
            accessibilityLabel={t("settings.host.tools.copyCommand", { name: tool.name })}
          >
            {t(copied ? "settings.host.tools.copied" : "settings.host.tools.copy")}
          </Button>
        </View>
        {copyFailed ? (
          <Text accessibilityRole="alert" style={settingsStyles.rowError}>
            {t("settings.host.tools.copyFailed")}
          </Text>
        ) : null}
        <View style={styles.detail}>
          <Text style={settingsStyles.rowHint}>{t("settings.host.tools.usage")}</Text>
          <Text selectable style={styles.code}>
            {tool.usage}
          </Text>
        </View>
        <View style={styles.detail}>
          <Text style={settingsStyles.rowHint}>{t("settings.host.tools.requirements")}</Text>
          <Text selectable style={settingsStyles.rowTitle}>
            {tool.requirements.length > 0
              ? tool.requirements.join(" · ")
              : t("settings.host.tools.noRequirements")}
          </Text>
        </View>
      </View>
    </View>
  );
}

function ToolCatalogContent({ catalog }: { catalog: ReturnType<typeof useToolCatalog> }) {
  const { t } = useTranslation();
  const [search, setSearch] = useState("");
  const [source, setSource] = useState<ToolSourceFilter>("all");
  const tools = useMemo(
    () => filterCliTools(catalog.tools, search, source),
    [catalog.tools, search, source],
  );
  const sourceOptions = useMemo(
    () => [
      { value: "all" as const, label: t("settings.host.tools.sources.all") },
      { value: "builtin" as const, label: t("settings.host.tools.sources.builtin") },
      { value: "custom" as const, label: t("settings.host.tools.sources.custom") },
    ],
    [t],
  );
  const canRefresh = catalog.status !== "offline" && catalog.status !== "unsupported";
  const { isRefreshing, refresh } = catalog;
  const refreshButton = useMemo(
    () => (
      <Button
        size="sm"
        variant="ghost"
        leftIcon={RefreshCw}
        disabled={!canRefresh}
        loading={isRefreshing}
        onPress={refresh}
      >
        {t("settings.host.tools.refresh")}
      </Button>
    ),
    [canRefresh, isRefreshing, refresh, t],
  );

  return (
    <SettingsSection title={t("settings.host.tools.title")} trailing={refreshButton}>
      <Text style={settingsStyles.rowHint}>{t("settings.host.tools.description")}</Text>
      {catalog.status === "offline" || catalog.status === "unsupported" ? (
        <Alert
          variant="warning"
          description={t(`settings.host.tools.${catalog.status}`)}
          testID={`cli-tools-${catalog.status}`}
        />
      ) : null}
      {catalog.status === "loading" ? (
        <Text style={settingsStyles.rowHint}>{t("settings.host.tools.loading")}</Text>
      ) : null}
      {catalog.status === "error" || (catalog.status === "ready" && catalog.error) ? (
        <Alert
          variant="error"
          title={t("settings.host.tools.loadFailed")}
          description={catalog.error}
        />
      ) : null}
      {catalog.status === "ready" ? (
        <>
          <View style={styles.filters}>
            <View style={styles.search}>
              <SearchField
                value={search}
                onChangeText={setSearch}
                placeholder={t("settings.host.tools.searchPlaceholder")}
                clearAccessibilityLabel={t("settings.host.tools.clearSearch")}
                testID="cli-tools-search"
              />
            </View>
            <SegmentedControl
              value={source}
              onValueChange={setSource}
              options={sourceOptions}
              size="sm"
              style={styles.sourceFilters}
            />
          </View>
          {catalog.configError ? (
            <Alert
              variant="warning"
              title={t("settings.host.tools.configError")}
              description={catalog.configError}
            />
          ) : null}
          {tools.length === 0 ? (
            <Text style={settingsStyles.rowHint}>
              {t(
                catalog.tools.length === 0
                  ? "settings.host.tools.empty"
                  : "settings.host.tools.noMatches",
              )}
            </Text>
          ) : (
            tools.map((tool) => <ToolCatalogRow key={`${tool.id}:${tool.command}`} tool={tool} />)
          )}
          <Text style={settingsStyles.rowHint}>{t("settings.host.tools.customHint")}</Text>
          {catalog.configPath ? (
            <Text selectable style={settingsStyles.rowHint}>
              {t("settings.host.tools.configPath", { path: catalog.configPath })}
            </Text>
          ) : null}
        </>
      ) : null}
    </SettingsSection>
  );
}

export function ToolCatalogPage({ serverId }: { serverId: string }) {
  const catalog = useToolCatalog(serverId);
  return <ToolCatalogContent key={serverId} catalog={catalog} />;
}

const styles = StyleSheet.create((theme) => ({
  tool: {
    padding: theme.spacing[4],
    gap: theme.spacing[3],
  },
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[3],
  },
  name: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 200,
    minWidth: 0,
  },
  detail: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
    gap: theme.spacing[1],
  },
  code: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontFamily: theme.fontFamily.mono,
    flexShrink: 1,
  },
  filters: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[3],
  },
  search: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 260,
    maxWidth: 420,
    minWidth: 0,
  },
  sourceFilters: {
    flexWrap: "wrap",
  },
}));
