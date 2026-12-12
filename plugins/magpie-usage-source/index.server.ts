import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createMagpieUsageSource } from "./server/usage.js";

export default function contribute(server: Pick<PluginServerContext, "registerUsageSource">) {
  server.registerUsageSource(createMagpieUsageSource());
  return () => {};
}
