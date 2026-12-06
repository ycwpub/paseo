import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";

export function observePluginSidebarCatalog(
  client: Pick<DaemonClient, "observeEvents">,
  refresh: () => void,
): () => void {
  let active = true;
  const observation = client.observeEvents(["status.plugin_catalog_changed"]);
  const unsubscribe = observation.subscribe({
    snapshot: () => {
      if (active) refresh();
    },
    update: (message) => {
      if (
        active &&
        message.type === "status" &&
        message.payload.status === "plugin_catalog_changed"
      )
        refresh();
    },
  });
  return () => {
    active = false;
    unsubscribe();
    void observation
      .release()
      .catch((error) => console.warn("[Plugins] Failed to release sidebar catalog", error));
  };
}
