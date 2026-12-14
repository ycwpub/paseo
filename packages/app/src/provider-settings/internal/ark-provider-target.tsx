import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { ArkConnection } from "@getpaseo/protocol/ark-models";
import { SelectField } from "@/components/ui/select-field";
import { useDaemonConfig } from "@/hooks/use-daemon-config";

export function ArkProviderTarget({
  serverId,
  target,
  locked,
  select,
  disabled,
}: {
  serverId: string;
  target: { id: string; label: string };
  locked: boolean;
  select: (connection?: ArkConnection) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const { config } = useDaemonConfig(serverId);
  const connections = config?.arkConnections;
  const options = useMemo(
    () => [
      { id: "new", value: "new", label: t("modelManagement.newProvider") },
      ...Object.values(connections ?? {}).map((entry) => ({
        id: entry.id,
        value: entry.id,
        label: entry.providerName ?? entry.id,
      })),
    ],
    [connections, t],
  );
  const change = useCallback(
    (value: string) => select(connections?.[value]),
    [connections, select],
  );
  const display = useMemo(
    () => ({ label: target.label || t("modelManagement.newProvider") }),
    [target.label, t],
  );
  return (
    <SelectField
      value={target.id}
      selectedDisplay={display}
      options={options}
      onChange={change}
      disabled={disabled || locked}
      label={t("modelManagement.target")}
      title={t("modelManagement.target")}
      placeholder={t("modelManagement.newProvider")}
      emptyText={t("modelManagement.empty")}
      testID="ark-provider-target"
    />
  );
}
