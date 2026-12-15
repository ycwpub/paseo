import { useMemo } from "react";
import { useLocalSearchParams } from "expo-router";
import type { SettingsView } from "@/navigation/settings-feature-navigation";
import { parseArkPageParams } from "./ark-page-route";

type Params = Parameters<typeof parseArkPageParams>[0];

export function withArkSettingsPage(view: SettingsView, params: Params): SettingsView {
  if (view.kind !== "provider" || view.apiPage) return view;
  const apiPage = parseArkPageParams(params);
  return apiPage ? { ...view, apiPage } : view;
}

export function useArkSettingsView(view: SettingsView): SettingsView {
  const params = useLocalSearchParams();
  return useMemo(
    () =>
      withArkSettingsPage(view, {
        apiPage: params.apiPage,
        modelId: params.modelId,
        agent: params.agent,
        create: params.create,
      }),
    [view, params.apiPage, params.modelId, params.agent, params.create],
  );
}
