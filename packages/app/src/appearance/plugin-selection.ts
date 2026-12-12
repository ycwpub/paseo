export interface PluginAppearanceSelection {
  serverId: string;
  appearance: "light" | "dark" | "system";
  themeId?: string;
}
type Handler = (selection: PluginAppearanceSelection) => Promise<void>;
let handler: Handler | undefined;

export function registerPluginAppearanceHandler(next: Handler): () => void {
  handler = next;
  return () => {
    if (handler === next) handler = undefined;
  };
}
export async function applyPluginAppearance(selection: PluginAppearanceSelection): Promise<void> {
  if (!handler) throw new Error("Appearance host is not ready");
  await handler(selection);
}
