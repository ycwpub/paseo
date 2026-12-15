import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ArkConnectionResult } from "@getpaseo/protocol/ark-models";
import { SettingsRow } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { useToast } from "@/contexts/toast-api-context";
import { ArkProviderSheet } from "./ark-provider-sheet";
import { savedArkProviderId } from "./model-management-state";

/** A managed connection entry composed into the native provider catalog. */
export function ArkCatalogEntry({
  host,
  add,
  close,
  busy,
}: {
  host: string;
  add: (providerId: string) => void;
  close: () => void;
  busy: string | null;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const open = useCallback(() => setEditing(true), []);
  const cancel = useCallback(() => setEditing(false), []);
  const saved = useCallback(
    (result: ArkConnectionResult, refreshFailed?: boolean) => {
      setEditing(false);
      close();
      if (refreshFailed) toast.error(t("arkConnections.errors.refresh"));
      else
        toast.show(
          t(result.diagnostic?.verified ? "arkConnections.saved" : "arkConnections.savedUntested"),
          { variant: "success" },
        );
      const provider = savedArkProviderId(result);
      if (provider) add(provider);
    },
    [add, close, t, toast],
  );
  return (
    <>
      <SettingsRow label={t("arkConnections.addProvider")} hint={t("arkConnections.hostHint")}>
        <Button
          variant="outline"
          onPress={open}
          disabled={busy !== null}
          testID="provider-catalog-add-ark"
        >
          {t("arkConnections.addProvider")}
        </Button>
      </SettingsRow>
      <ArkProviderSheet serverId={host} visible={editing} onClose={cancel} onSaved={saved} />
    </>
  );
}
