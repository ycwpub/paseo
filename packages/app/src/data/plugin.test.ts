import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import type { PluginListItem, PluginState } from "@getpaseo/protocol/messages";
import { pluginListQueryKey } from "@/plugins/plugin-list";
import { pluginsQueryKey } from "./plugin";

vi.mock("@/runtime/host-features", () => ({}));
vi.mock("@/runtime/host-runtime", () => ({}));

describe("plugin catalog cache isolation", () => {
  it.each(["configured-first", "catalog-first"] as const)(
    "keeps configured plugin consumers and the catalog independent when %s",
    (order) => {
      const queryClient = new QueryClient();
      const configuredKey = pluginListQueryKey("local");
      const catalogKey = pluginsQueryKey("local");
      const configured = [{ id: "bamboo", name: "Bamboo" }] as PluginListItem[];
      const catalog: PluginState = { plugins: [], marketplaces: [] };
      const writes =
        order === "configured-first"
          ? [
              () => queryClient.setQueryData(configuredKey, configured),
              () => queryClient.setQueryData(catalogKey, catalog),
            ]
          : [
              () => queryClient.setQueryData(catalogKey, catalog),
              () => queryClient.setQueryData(configuredKey, configured),
            ];
      for (const write of writes) write();

      const configuredData = queryClient.getQueryData<PluginListItem[]>(configuredKey) ?? [];
      expect(configuredData.map((plugin) => plugin.id)).toEqual(["bamboo"]);
      expect(queryClient.getQueryData<PluginState>(catalogKey)).toEqual(catalog);
      queryClient.clear();
    },
  );
});
