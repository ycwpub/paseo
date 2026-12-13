import type { ComponentType } from "react";
import type { PluginSurfaceProps, PluginOpenScreenInput } from "./contracts.js";

/** A persistent, non-modal surface on this installation's host, independent of navigation. */
export interface PluginOverlayProps extends PluginSurfaceProps {
  openScreen(input: PluginOpenScreenInput): void;
}

/**
 * Mounted once per installation at the app root until removed or the plugin stops. The host
 * reserves no layout space and keeps overlays below modal layers. Use pointerEvents="box-none"
 * on full-size views so only the overlay's controls intercept input; do not portal outside it.
 */
export interface PluginOverlayContribution {
  id: string;
  Component: ComponentType<PluginOverlayProps>;
}
