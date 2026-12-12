import { expect, test, vi } from "vitest";
import { applyPluginAppearance, registerPluginAppearanceHandler } from "./plugin-selection";

test("theme application uses the active host and releases only its own handler", async () => {
  await expect(applyPluginAppearance({ serverId: "one", appearance: "dark" })).rejects.toThrow(
    "ready",
  );
  const first = registerPluginAppearanceHandler(vi.fn(async () => {}));
  const current = vi.fn(async () => {});
  const stop = registerPluginAppearanceHandler(current);
  first();
  await applyPluginAppearance({ serverId: "one", appearance: "dark", themeId: "owned" });
  expect(current).toHaveBeenCalledWith({ serverId: "one", appearance: "dark", themeId: "owned" });
  stop();
  await expect(applyPluginAppearance({ serverId: "one", appearance: "light" })).rejects.toThrow(
    "ready",
  );
});
