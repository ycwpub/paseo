import type { PaseoApi } from "@getpaseo/client";
import type { PluginNativeBridge } from "./native.js";
export type PluginHostNativeBridge = PluginNativeBridge;

declare module "./contracts.js" {
  interface PluginServerContext {
    /** Optional typed native host operations, scoped to this plugin's installed identity. */
    readonly native?: PluginNativeBridge;
    /** Connected daemon API for registration-time background initialization. */
    readonly paseo?: PaseoApi;
    /** Host-scoped private storage; absent on older hosts. Never use a checkout for mutable state. */
    readonly dataDirectory?: string;
    /** Installed read-only plugin resources, including declared runtime dependencies. */
    readonly resourceDirectory?: string;
  }
}
